// headers.js — the header set PRISM ships for the hosted-C environment.
//
// gcc compiles the SAME source against its own headers; these exist only so that an unmodified
// `#include <stdio.h>` resolves on PRISM's side. They therefore declare exactly what
// src/runtime/runtime.js implements and nothing more — a declaration with no implementation would
// turn a clean "undeclared function" error into a mysterious runtime failure.
//
// Types are the i386 ones (`size_t` is `unsigned int`, not `unsigned long`), because a mismatch here
// would show up as a wrong argument width in a printf and be blamed on the emitter.

import { DJGPP_HEADERS } from './headers-djgpp.js';
import { C99_MATH_FORMS } from '../libc/math-forms.js';
import { WATCOM_HEADERS, WATCOM_DOS_H, WATCOM_I86_H } from './headers-watcom.js';
import { SVGALIB_HEADERS } from './headers-svgalib.js';
import { WIN32_HEADERS } from './headers-win32.js';
import { MMINTRIN_H, XMMINTRIN_H } from './headers-mmx.js';
import { D3D9_H, OLECTL_H, CRTDBG_H } from './headers-d3d9.js';
import { DINPUT_H } from './headers-dinput.js';
import { DSOUND_H } from './headers-dsound.js';

const STDDEF = `
#ifndef _PRISM_STDDEF_H
#define _PRISM_STDDEF_H
typedef unsigned int size_t;
typedef int ptrdiff_t;
#ifndef _PRISM_WCHAR_T
#define _PRISM_WCHAR_T
/*
 * Two ABIs disagree about this and both are in use here. i386 SysV makes wchar_t a signed int, which
 * is what DJGPP and Linux targets get; the Microsoft ABI makes it a 16-bit UTF-16 code unit, and a
 * Win32 program that calls the W entry points or walks a wide string depends on that width.
 */
#ifdef _WIN32
typedef unsigned short wchar_t;
typedef unsigned short wint_t;
#else
typedef int wchar_t;
typedef unsigned int wint_t;
#endif
#endif
#ifndef NULL
/* C++'s is an integer: void * converts to no other pointer there, and Doom 3 assigns NULL to ints */
#ifdef __cplusplus
#define NULL 0
#else
#define NULL ((void *)0)
#endif
#endif
#define offsetof(t, m) __builtin_offsetof(t, m)
/* C11's and C++11's, as gcc 4.9's <stddef.h> declares it. */
#if (defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L) || (defined(__cplusplus) && __cplusplus >= 201103L)
typedef struct {
  long long __max_align_ll __attribute__((__aligned__(__alignof__(long long))));
  long double __max_align_ld __attribute__((__aligned__(__alignof__(long double))));
} max_align_t;
#endif
#endif
`;

const INTTYPES = `
#ifndef _PRISM_INTTYPES_H
#define _PRISM_INTTYPES_H
#include <stdint.h>
/*
 * The i386 widths: int and long are 32 bits, long long is 64, and intmax_t is the long long. So the
 * 64-bit conversions need the ll modifier and the 32-bit ones need none -- which is the whole reason
 * these macros exist rather than being spelled inline at each call.
 */
#define PRId8    "d"
#define PRIi8    "i"
#define PRIu8    "u"
#define PRIx8    "x"
#define PRIX8    "X"
#define PRId16   "d"
#define PRIi16   "i"
#define PRIu16   "u"
#define PRIx16   "x"
#define PRIX16   "X"
#define PRId32   "d"
#define PRIi32   "i"
#define PRIu32   "u"
#define PRIo32   "o"
#define PRIx32   "x"
#define PRIX32   "X"
#define PRId64   "lld"
#define PRIi64   "lli"
#define PRIu64   "llu"
#define PRIo64   "llo"
#define PRIx64   "llx"
#define PRIX64   "llX"
#define PRIdMAX  PRId64
#define PRIiMAX  PRIi64
#define PRIuMAX  PRIu64
#define PRIxMAX  PRIx64
#define PRIXMAX  PRIX64
#define PRIdPTR  "d"
#define PRIuPTR  "u"
#define PRIxPTR  "x"
#define SCNd32   "d"
#define SCNu32   "u"
#define SCNx32   "x"
#define SCNd64   "lld"
#define SCNu64   "llu"
#define SCNx64   "llx"
#define SCNdPTR  "d"
#define SCNuPTR  "u"
#define SCNxPTR  "x"
intmax_t strtoimax(const char *nptr, char **endptr, int base);
uintmax_t strtoumax(const char *nptr, char **endptr, int base);
/* imaxdiv returns a structure, which the runtime's calls cannot: here, in the header, as <stdlib.h>'s div is. */
typedef struct { intmax_t quot, rem; } imaxdiv_t;
static __inline__ intmax_t imaxabs(intmax_t n) { return n < 0 ? -n : n; }
static __inline__ imaxdiv_t imaxdiv(intmax_t n, intmax_t d) { imaxdiv_t r; r.quot = n / d; r.rem = n % d; return r; }
/* The wide ones are src/env/wide.c's, for a target that lists it. */
#include <stddef.h>
intmax_t wcstoimax(const wchar_t *nptr, wchar_t **endptr, int base);
uintmax_t wcstoumax(const wchar_t *nptr, wchar_t **endptr, int base);
#endif
`;

const WCHAR_H = `
#ifndef _PRISM_WCHAR_H
#define _PRISM_WCHAR_H
#include <stddef.h>
/*
 * The conversion state for the multibyte functions. It has to be a complete type because callers
 * declare one as a struct member -- PuTTY's stripctrl.c holds two -- but nothing here inspects it:
 * the C locale converts one byte at a time and carries no state between calls.
 */
typedef struct { int __count; unsigned int __value; } mbstate_t;
#define WEOF ((wint_t)-1)
size_t wcslen(const wchar_t *s);
wchar_t *wcscpy(wchar_t *d, const wchar_t *s);
wchar_t *wcscat(wchar_t *d, const wchar_t *s);
wchar_t *wcsncpy(wchar_t *d, const wchar_t *s, size_t n);
int wcscmp(const wchar_t *a, const wchar_t *b);
int wcsncmp(const wchar_t *a, const wchar_t *b, size_t n);
size_t mbrtowc(wchar_t *pwc, const char *s, size_t n, mbstate_t *ps);
size_t wcrtomb(char *s, wchar_t wc, mbstate_t *ps);
size_t mbrlen(const char *s, size_t n, mbstate_t *ps);
int mbsinit(const mbstate_t *ps);
wint_t btowc(int c);
int wctob(wint_t c);
size_t wcsxfrm(wchar_t *d, const wchar_t *s, size_t n);
wchar_t *wcschr(const wchar_t *s, wchar_t c);
/* src/env/wide.c, for a target that lists it */
wchar_t *wcsrchr(const wchar_t *s, wchar_t c);
wchar_t *wcstok(wchar_t *s, const wchar_t *delim, wchar_t **save);
long wcstol(const wchar_t *s, wchar_t **end, int base);
int swscanf(const wchar_t *s, const wchar_t *fmt, ...);
wchar_t *wmemcpy(wchar_t *d, const wchar_t *s, size_t n);
wchar_t *wmemmove(wchar_t *d, const wchar_t *s, size_t n);
wchar_t *wmemset(wchar_t *d, wchar_t c, size_t n);
int wmemcmp(const wchar_t *a, const wchar_t *b, size_t n);
wchar_t *wmemchr(const wchar_t *s, wchar_t c, size_t n);
/* The rest of C95's list, in wide.c too. A FILE and a va_list are spelt as <stdio.h> and <stdarg.h> spell
   them, so this header needs neither; struct tm stays incomplete, as C99 7.24.1 leaves it. */
struct tm;
wint_t fgetwc(struct _PRISM_FILE *stream);
wint_t getwc(struct _PRISM_FILE *stream);
wint_t getwchar(void);
wint_t fputwc(wchar_t c, struct _PRISM_FILE *stream);
wint_t putwc(wchar_t c, struct _PRISM_FILE *stream);
wint_t putwchar(wchar_t c);
wint_t ungetwc(wint_t c, struct _PRISM_FILE *stream);
wchar_t *fgetws(wchar_t *s, int n, struct _PRISM_FILE *stream);
int fputws(const wchar_t *s, struct _PRISM_FILE *stream);
int fwide(struct _PRISM_FILE *stream, int mode);
size_t mbsrtowcs(wchar_t *dst, const char **src, size_t n, mbstate_t *ps);
size_t wcsrtombs(char *dst, const wchar_t **src, size_t n, mbstate_t *ps);
int wcscoll(const wchar_t *a, const wchar_t *b);
wchar_t *wcsncat(wchar_t *d, const wchar_t *s, size_t n);
size_t wcsspn(const wchar_t *s, const wchar_t *set);
size_t wcscspn(const wchar_t *s, const wchar_t *set);
wchar_t *wcspbrk(const wchar_t *s, const wchar_t *set);
wchar_t *wcsstr(const wchar_t *h, const wchar_t *n);
unsigned long wcstoul(const wchar_t *s, wchar_t **end, int base);
long long wcstoll(const wchar_t *s, wchar_t **end, int base);
unsigned long long wcstoull(const wchar_t *s, wchar_t **end, int base);
double wcstod(const wchar_t *s, wchar_t **end);
float wcstof(const wchar_t *s, wchar_t **end);
long double wcstold(const wchar_t *s, wchar_t **end);
int swprintf(wchar_t *s, size_t n, const wchar_t *fmt, ...);
int fwprintf(struct _PRISM_FILE *stream, const wchar_t *fmt, ...);
int wprintf(const wchar_t *fmt, ...);
int vswprintf(wchar_t *s, size_t n, const wchar_t *fmt, char *ap);
int vfwprintf(struct _PRISM_FILE *stream, const wchar_t *fmt, char *ap);
int vwprintf(const wchar_t *fmt, char *ap);
int fwscanf(struct _PRISM_FILE *stream, const wchar_t *fmt, ...);
int wscanf(const wchar_t *fmt, ...);
int vswscanf(const wchar_t *s, const wchar_t *fmt, char *ap);
int vfwscanf(struct _PRISM_FILE *stream, const wchar_t *fmt, char *ap);
int vwscanf(const wchar_t *fmt, char *ap);
size_t wcsftime(wchar_t *s, size_t n, const wchar_t *fmt, const struct tm *tm);
#endif
`;

const WCTYPE_H = `
#ifndef _PRISM_WCTYPE_H
#define _PRISM_WCTYPE_H
#include <stddef.h>
int iswprint(wint_t c);
int iswspace(wint_t c);
wint_t towupper(wint_t c);
wint_t towlower(wint_t c);
/* The rest of C95's <wctype.h>, in src/env/wide.c; the types as glibc spells them on i386. */
typedef unsigned long wctype_t;
typedef const int *wctrans_t;
int iswalnum(wint_t c);
int iswalpha(wint_t c);
int iswblank(wint_t c);
int iswcntrl(wint_t c);
int iswdigit(wint_t c);
int iswgraph(wint_t c);
int iswlower(wint_t c);
int iswpunct(wint_t c);
int iswupper(wint_t c);
int iswxdigit(wint_t c);
wctype_t wctype(const char *name);
int iswctype(wint_t c, wctype_t t);
wctrans_t wctrans(const char *name);
wint_t towctrans(wint_t c, wctrans_t t);
#endif
`;

const STDIO = `
#ifndef _PRISM_STDIO_H
#define _PRISM_STDIO_H
#include <stddef.h>
/*
 * DJGPP's <stdio.h> DEFINES va_list, where glibc's keeps it to itself: it carries the line
 * __DJ_va_list, which <sys/djtypes.h> expands to the typedef (read at
 * delorie.com/djgpp/doc/incs/stdio.h, not remembered). A DOS program may therefore use va_list
 * after including only <stdio.h>, and MAME 0.37b5's src/msdos/msdos.c does.
 */
#ifdef __DJGPP__
#include <stdarg.h>
#endif
typedef struct _PRISM_FILE FILE;
/*
 * A FILE * here is a token the runtime hands out, never a pointer to the structure -- but a Linux
 * program may ask its SIZE: Abuse's mdlread.c reserves sizeof(FILE) before an fopen. glibc's i386
 * struct _IO_FILE is 148 bytes; elsewhere (DJGPP, Watcom, Borland) it stays incomplete.
 *
 * Its first fields carry glibc's names at glibc's offsets (0, 4 ... 52, 56, 60): STLport 4.6.2
 * keeps a streambuf's get and put areas in FILE objects of ITS OWN through them
 * (stl/_stdio_file.h, _STLP_USE_GLIBC). Read through a FILE * the runtime handed out they mean
 * nothing -- STLport does that only for _fileno, and only when cout is not synchronised with stdio.
 */
#if defined(__linux__) && !defined(_PRISM_FILE_DEFINED)
#define _PRISM_FILE_DEFINED
struct _PRISM_FILE {
  int _flags;
  char *_IO_read_ptr, *_IO_read_end, *_IO_read_base;
  char *_IO_write_base, *_IO_write_ptr, *_IO_write_end;
  char *_IO_buf_base, *_IO_buf_end;
  char *_IO_save_base, *_IO_backup_base, *_IO_save_end;
  void *_markers;
  struct _PRISM_FILE *_chain;
  int _fileno;
  int _flags2;
  char __opaque[148 - 64];
};
#endif
/* Watcom's struct __iobuf: _ptr, _cnt, _link, _flag, _handle, _bufsize, _ungotten under its pack(1) -- 26 bytes. */
#if defined(__WATCOMC__) && !defined(_PRISM_FILE_DEFINED)
#define _PRISM_FILE_DEFINED
struct _PRISM_FILE { char __opaque[26]; };
#endif
/*
 * TENTATIVE definitions, not externs — the same reason as errno: these have to EXIST somewhere and no
 * PRISM translation unit defines them. C89's common-symbol rule merges them by name across units, and
 * installStdio fills in the three sentinels once the image is linked.
 */
FILE *stdin;
FILE *stdout;
FILE *stderr;
#define EOF (-1)
#define BUFSIZ 8192
#define FILENAME_MAX 4096
#define FOPEN_MAX 64
#define L_tmpnam 20
#define TMP_MAX 238328
/* glibc's. PHP makes it "" when it is missing, and then has no temporary directory. */
#if !defined(__PRISM_REALMODE__) && !defined(__WATCOMC__) && !defined(_WIN32)
#define P_tmpdir "/tmp"
#endif
int printf(const char *fmt, ...);
int fprintf(FILE *stream, const char *fmt, ...);
int sprintf(char *dst, const char *fmt, ...);
int snprintf(char *dst, size_t n, const char *fmt, ...);
int puts(const char *s);
int putchar(int c);
int fputs(const char *s, FILE *stream);
int fputc(int c, FILE *stream);
int putc(int c, FILE *stream);
int vprintf(const char *fmt, char *ap);
int vfprintf(FILE *stream, const char *fmt, char *ap);
int vsprintf(char *dst, const char *fmt, char *ap);
int vsscanf(const char *s, const char *fmt, char *ap);
int vfscanf(FILE *stream, const char *fmt, char *ap);
int vscanf(const char *fmt, char *ap);
int vsnprintf(char *dst, size_t n, const char *fmt, char *ap);
int vasprintf(char **out, const char *fmt, char *ap);
int asprintf(char **out, const char *fmt, ...);
/* MSVC's names for them (Doom 3's idStr::vsnPrintf) */
int _snprintf(char *dst, size_t n, const char *fmt, ...);
int _vsnprintf(char *dst, size_t n, const char *fmt, char *ap);
#if defined(__cplusplus) && defined(_MSC_VER) && _MSC_VER >= 1400
/* Visual C++ 2005's: what does not fit empties the buffer. Its invalid-parameter handler, which ends the program, is not called. */
char *__prism_va_start(void);
extern "C++" {
inline int vsprintf_s(char *dst, size_t size, const char *fmt, char *ap) { int n = vsnprintf(dst, size, fmt, ap); if (n >= 0 && (size_t)n < size) return n; if (size) dst[0] = 0; return -1; }
inline int sprintf_s(char *dst, size_t size, const char *fmt, ...) { char *ap = __prism_va_start(); int n = vsprintf_s(dst, size, fmt, ap); return n; }
template <size_t N> inline int vsprintf_s(char (&dst)[N], const char *fmt, char *ap) { return vsprintf_s(&dst[0], N, fmt, ap); }
template <size_t N> inline int sprintf_s(char (&dst)[N], const char *fmt, ...) { char *ap = __prism_va_start(); int n = vsprintf_s(&dst[0], N, fmt, ap); return n; }
}
#endif
FILE *fopen(const char *name, const char *mode);
FILE *freopen(const char *name, const char *mode, FILE *stream);
FILE *tmpfile(void);
int fclose(FILE *stream);
size_t fread(void *dst, size_t size, size_t count, FILE *stream);
size_t fwrite(const void *src, size_t size, size_t count, FILE *stream);
int fseek(FILE *stream, long off, int whence);
long ftell(FILE *stream);
/* POSIX's off_t forms. off_t is long here (<sys/types.h>), so they are fseek and ftell. */
int fseeko(FILE *stream, long off, int whence);
/* One thread, so a stream's lock has nobody to keep out, and the _unlocked forms are the plain ones. */
void flockfile(FILE *f);
void funlockfile(FILE *f);
int ftrylockfile(FILE *f);
int getc_unlocked(FILE *f);
int putc_unlocked(int c, FILE *f);
char *tempnam(const char *dir, const char *pfx);
long ftello(FILE *stream);
/* the controlling terminal's name; glibc's size and answer */
#define L_ctermid 9
char *ctermid(char *s);
void rewind(FILE *stream);
int fgetc(FILE *stream);
int getc(FILE *stream);
/* C90's, which the C front end knew as built-ins but no header declared (C++'s <cstdio> needs them by name) */
int getchar(void);
char *gets(char *s);
char *tmpnam(char *s);
/* glibc's reentrant tmpnam: the caller's buffer or nothing (NULL in, NULL out) */
char *tmpnam_r(char *s);
typedef long fpos_t;
int fgetpos(FILE *stream, fpos_t *pos);
int fsetpos(FILE *stream, const fpos_t *pos);
int ungetc(int c, FILE *stream);
char *fgets(char *dst, int n, FILE *stream);
/* POSIX 2008; ssize_t, which this header does not define, is long here (sys/types.h). */
long getdelim(char **line, size_t *n, int delim, FILE *stream);
long getline(char **line, size_t *n, FILE *stream);
int feof(FILE *stream);
int ferror(FILE *stream);
void clearerr(FILE *stream);
int fflush(FILE *stream);
/* POSIX, and it lives HERE because its argument is a FILE * -- declaring it in <sys/stat.h>
   broke every program that includes that header without <stdio.h>, Doom among them. */
int fileno(FILE *stream);
/* fdopen reopens a descriptor as a stream — trivially, since fileno is the identity here. */
FILE *fdopen(int fd, const char *mode);
void perror(const char *s);
void setbuf(FILE *stream, char *buf);
void setlinebuf(FILE *stream);
int setvbuf(FILE *stream, char *buf, int mode, size_t size);
FILE *popen(const char *cmd, const char *mode);
int pclose(FILE *stream);
#define _IONBF 2
#define _IOLBF 1
#define _IOFBF 0
int remove(const char *name);
int rename(const char *from, const char *to);
int fscanf(FILE *stream, const char *fmt, ...);
int sscanf(const char *s, const char *fmt, ...);
int scanf(const char *fmt, ...);
#define SEEK_SET 0
#define SEEK_CUR 1
#define SEEK_END 2
#endif
`;

const STDLIB = `
/* libstdc++ wraps <stdlib.h> and <math.h> in C++ (they include <cstdlib>, <cmath>), so std is declared: a
   unit may say "using namespace std;" with nothing else (Chromium B.S.U.'s TextFTGL.cpp). */
#ifdef __cplusplus
namespace std {}
#endif
char *getenv(const char *name);

double atof(const char *s);
#ifdef __linux__
/* glibc's <stdlib.h> includes <sys/types.h> (__USE_MISC, on by default), and that <endian.h>: Chocolate
   Duke3D's global.c includes only <stdlib.h> before declaring int32_t functions under BYTE_ORDER. */
#include <sys/types.h>
/* glibc's (__USE_MISC): digits of a double into a caller's buffer, as ecvt and fcvt without their static one */
#include <stddef.h>
int ecvt_r(double value, int ndigit, int *decpt, int *sign, char *buf, size_t len);
int fcvt_r(double value, int ndigit, int *decpt, int *sign, char *buf, size_t len);
#if __SIZEOF_LONG_DOUBLE__ == 8
int qecvt_r(long double value, int ndigit, int *decpt, int *sign, char *buf, size_t len);
int qfcvt_r(long double value, int ndigit, int *decpt, int *sign, char *buf, size_t len);
#endif
#endif
long atol(const char *s);

#ifndef _PRISM_STDLIB_H
#define _PRISM_STDLIB_H
#include <stddef.h>
void *malloc(size_t n);
void *calloc(size_t n, size_t sz);
void *realloc(void *p, size_t n);
void *reallocarray(void *p, size_t n, size_t size);
void free(void *p);
void exit(int code);
void abort(void);
double strtod(const char *s, char **end);
float strtof(const char *s, char **end);
long double strtold(const char *s, char **end);
int system(const char *cmd);
/* no kernel to have counted a load: unavailable, as glibc answers without /proc */
int getloadavg(double loadavg[], int nelem);
char *tmpnam(char *buf);
/* mkstemp fills the template's trailing XXXXXX and opens it; see src/env/stdio.js for why the
   descriptor it returns is also a usable FILE*. */
int mkstemp(char *tmpl);
long random(void);
void srandom(unsigned seed);
double drand48(void);
long lrand48(void);
long mrand48(void);
void srand48(long seed);
/*
 * RAND_MAX is glibc's, because src/runtime/runtime.js implements glibc's generator: the TYPE_3
 * additive-feedback one, whose output is 31 bits. The old ANSI sample LCG here returned 0..32767,
 * so this constant would have been 32767 -- it was never declared at all, which is the only reason
 * changing the generator could not turn a compiling program into a wrong answer.
 */
#define RAND_MAX 2147483647
int atoi(const char *s);
/* itoa is not ISO C. DJGPP and MSVC both declare it here, and Jump n Bump formats its scores
   with it -- so a program that calls it is not doing anything unusual for its compiler. */
char *itoa(int value, char *buffer, int radix);
#ifdef __WATCOMC__
/* Watcom's stdlib.h: ltoa (long is int in its flat model) and, for C, the min and max macros, which
   Duke Nukem 3D's GAME.C calls 73 times and never defines. */
static __inline__ char *ltoa(long value, char *buffer, int radix) { return itoa((int)value, buffer, radix); }
char *ultoa(unsigned long value, char *buffer, int radix);
#ifndef __cplusplus
#ifndef max
#define max(a,b) (((a) > (b)) ? (a) : (b))
#endif
#ifndef min
#define min(a,b) (((a) < (b)) ? (a) : (b))
#endif
#endif
#endif
void qsort(void *base, size_t n, size_t size, int (*cmp)(const void *, const void *));
void *bsearch(const void *key, const void *base, size_t n, size_t size, int (*cmp)(const void *, const void *));
int putenv(char *s);
/* div and ldiv return a structure, which the runtime's calls cannot: here, in the header, as C99
   defines them (the quotient truncated toward zero, the remainder taking the dividend's sign). */
typedef struct { int quot, rem; } div_t;
typedef struct { long quot, rem; } ldiv_t;
static __inline__ div_t div(int n, int d) { div_t r; r.quot = n / d; r.rem = n % d; return r; }
static __inline__ ldiv_t ldiv(long n, long d) { ldiv_t r; r.quot = n / d; r.rem = n % d; return r; }
typedef struct { long long quot, rem; } lldiv_t;
static __inline__ lldiv_t lldiv(long long n, long long d) { lldiv_t r; r.quot = n / d; r.rem = n % d; return r; }
int setenv(const char *name, const char *value, int overwrite);
int unsetenv(const char *name);
int clearenv(void);
int mbtowc(wchar_t *pwc, const char *s, size_t n);
int wctomb(char *s, wchar_t wc);
/* src/env/wide.c, for a target that lists it: the C locale, one byte per character. */
size_t mbstowcs(wchar_t *dst, const char *src, size_t n);
size_t wcstombs(char *dst, const wchar_t *src, size_t n);
long atol(const char *s);
int abs(int v);
/* C90's, known to the C front end as built-ins and now declared (C++'s <cstdlib> names them) */
int atexit(void (*fn)(void));
void _Exit(int status);
/* C11 */
int at_quick_exit(void (*fn)(void));
void quick_exit(int status);
int rand(void);
void srand(unsigned seed);
int mblen(const char *s, size_t n);
int mbtowc(wchar_t *pwc, const char *s, size_t n);
int wctomb(char *s, wchar_t wc);
long labs(long v);
#define MB_CUR_MAX ((size_t)1)
#define EXIT_SUCCESS 0
#define EXIT_FAILURE 1
/* glibc's stdlib.h gives an XPG program the wait-status macros, for system()'s answer; sys/wait.h's encoding. */
#if (defined _GNU_SOURCE || defined _XOPEN_SOURCE) && !defined WEXITSTATUS
#define WEXITSTATUS(s) (((s) & 0xff00) >> 8)
#define WTERMSIG(s) ((s) & 0x7f)
#define WSTOPSIG(s) WEXITSTATUS(s)
#define WIFEXITED(s) (WTERMSIG(s) == 0)
#define WIFSIGNALED(s) (((signed char)(((s) & 0x7f) + 1) >> 1) > 0)
#define WIFSTOPPED(s) (((s) & 0xff) == 0x7f)
#endif
#endif
long strtol(const char *s, char **end, int base);
unsigned long strtoul(const char *s, char **end, int base);
/* 64-bit conversions, where there is a 64-bit integer: a real-mode compiler has no long long. */
#ifndef __PRISM_REALMODE__
long long llabs(long long v);
long long strtoll(const char *s, char **end, int base);
long long atoll(const char *s);
char *realpath(const char *path, char *resolved);
unsigned long long strtoull(const char *s, char **end, int base);
#endif
`;

const STRING = `

#ifndef _PRISM_STRING_H
#define _PRISM_STRING_H
#include <stddef.h>
size_t strlen(const char *s);
size_t strnlen(const char *s, size_t maxlen);
char *strcpy(char *d, const char *s);
char *strncpy(char *d, const char *s, size_t n);
char *strcat(char *d, const char *s);
int strcmp(const char *a, const char *b);
int strncmp(const char *a, const char *b, size_t n);
char *strchr(const char *s, int c);
char *strpbrk(const char *s, const char *accept);
char *strrchr(const char *s, int c);
char *strncat(char *d, const char *s, size_t n);
/* strcoll compares in the LOCALE's collating order; there is one locale here and it is C, where
   that order is strcmp's. Saying so is the whole implementation. */
int strcoll(const char *a, const char *b);
char *strdup(const char *s);
/* POSIX.1-2008: at most n bytes, always terminated. */
char *strndup(const char *s, size_t n);
char *strtok(char *s, const char *delim);
char *strtok_r(char *s, const char *delim, char **save);
void explicit_bzero(void *s, size_t n);
void bzero(void *s, size_t n);
/* <strings.h>'s, which glibc's <string.h> includes by default and bionic's too: 4.2BSD's copy (overlap allowed) and compare */
void bcopy(const void *src, void *dst, size_t n);
int bcmp(const void *a, const void *b, size_t n);
char *strerror_r(int errnum, char *buf, size_t n);   /* the GNU one, which returns the text */
/* C90's, known to the C front end as built-ins and now declared (C++'s <cstring> names them) */
void *memchr(const void *s, int c, size_t n);
void *memrchr(const void *s, int c, size_t n);
void *memmem(const void *hay, size_t haylen, const void *needle, size_t needlelen);
size_t strxfrm(char *dst, const char *src, size_t n);
size_t strcspn(const char *s, const char *reject);
size_t strspn(const char *s, const char *accept);
char *strstr(const char *haystack, const char *needle);
char *strerror(int errnum);
size_t strxfrm(char *d, const char *s, size_t n);
void *memcpy(void *d, const void *s, size_t n);
void *memmove(void *d, const void *s, size_t n);
void *memset(void *d, int v, size_t n);
int memcmp(const void *a, const void *b, size_t n);
int strcasecmp(const char *a, const char *b);
char *strcasestr(const char *haystack, const char *needle);   /* GNU, as glibc declares it */
/*
 * MSVC spells these with a leading underscore, and a program built for Windows uses that spelling
 * even in files that include no Windows header at all -- Quake II's q_shared.c is one. So the alias
 * belongs beside the function it aliases, not in headers-win32.js: putting it there reached only
 * what pulls in windows.h, which is a smaller set than the programs that ask for it.
 */
int _stricmp(const char *a, const char *b);
int _strnicmp(const char *a, const char *b, unsigned long n);
int strncasecmp(const char *a, const char *b, size_t n);
#endif
`;

const MATH_BASE = `
/* libstdc++ wraps <stdlib.h> and <math.h> in C++ (they include <cstdlib>, <cmath>), so std is declared: a
   unit may say "using namespace std;" with nothing else (Chromium B.S.U.'s TextFTGL.cpp). */
#ifdef __cplusplus
namespace std {}
#endif
#define INFINITY (1.0e308 * 10.0)
#define NAN (INFINITY - INFINITY)
#define HUGE_VAL INFINITY
#define HUGE 3.40282347e+38F
/* C99's evaluation types (7.12/2): PRISM computes a float as a float and a double as a double (FLT_EVAL_METHOD 0),
   so they are the types themselves. libstdc++ 4.9's <cmath> names ::double_t in C++11. */
#if (defined(__STDC_VERSION__) && __STDC_VERSION__ >= 199901L) || (defined(__cplusplus) && __cplusplus >= 201103L)
typedef float float_t;
typedef double double_t;
#endif

/*
 * The M_ constants. Not ISO C -- they are X/Open, and glibc hides them behind _USE_MATH_DEFINES on
 * some targets -- but every DJGPP and Unix math.h of this era defined them unconditionally, and
 * programs of this era use them unconditionally: MAME 0.4's cclimber/PSG.C builds its wave table
 * with \`128*cos(2*M_PI*i/WTS)\` and nothing declares M_PI itself.
 */
#define M_E        2.7182818284590452354
#define M_LOG2E    1.4426950408889634074
#define M_LOG10E   0.43429448190325182765
#define M_LN2      0.69314718055994530942
#define M_LN10     2.30258509299404568402
#define M_PI       3.14159265358979323846
#define M_PI_2     1.57079632679489661923
#define M_PI_4     0.78539816339744830962
#define M_1_PI     0.31830988618379067154
#define M_2_PI     0.63661977236758134308
#define M_2_SQRTPI 1.12837916709551257390
#define M_SQRT2    1.41421356237309504880
#define M_SQRT1_2  0.70710678118654752440

#ifndef _PRISM_MATH_H
#define _PRISM_MATH_H
double sqrt(double x);
double sin(double x);
double cos(double x);
double tan(double x);
double cosh(double x);
double sinh(double x);
double tanh(double x);
double hypot(double x, double y);
double atan(double x);
double asin(double x);
double round(double x);
double trunc(double x);
long lround(double x);
float roundf(float x);
float truncf(float x);
double acos(double x);
double atan2(double y, double x);
double exp(double x);
double log(double x);
double log10(double x);
double pow(double x, double y);
double floor(double x);
double modf(double x, double *ip);
float modff(float x, float *ip);
/* The classification functions, as glibc's <math.h> declares them (BSD's finite, and isnan/isinf). */
int finite(double x);
int isnan(double x);
/* C99's comparisons that raise nothing on a NaN: no exception is raised here by the plain ones either. */
#define isunordered(x, y) __extension__ ({ __typeof__(x) _prism_x = (x); __typeof__(y) _prism_y = (y); _prism_x != _prism_x || _prism_y != _prism_y; })
#define isgreater(x, y) ((x) > (y))
#define isgreaterequal(x, y) ((x) >= (y))
#define isless(x, y) ((x) < (y))
#define islessequal(x, y) ((x) <= (y))
#define islessgreater(x, y) __extension__ ({ __typeof__(x) _prism_x = (x); __typeof__(y) _prism_y = (y); _prism_x < _prism_y || _prism_x > _prism_y; })
int isinf(double x);
/* C99's isfinite is a macro over any floating type; a float widens to double exactly. */
#define isfinite(x) finite(x)
double ceil(double x);
double fabs(double x);
double fmod(double x, double y);
/*
 * The float family. Each is the double one rounded to float on the way out, which is what the C
 * library guarantees and what Math.fround expresses exactly. Named because csmith's safe_math.h
 * calls fabsf on every float operation it guards -- nothing hand-written here had ever needed one.
 */
float sqrtf(float x);
float log2f(float x);
double log2(double x);
float sinf(float x);
float cosf(float x);
float tanf(float x);
float atanf(float x);
float acosf(float x);
float asinf(float x);
float sinhf(float x);
float coshf(float x);
float tanhf(float x);
float atan2f(float y, float x);
float expf(float x);
float logf(float x);
float log10f(float x);
float powf(float x, float y);
float floorf(float x);
/* C99: to the nearest integer in the current rounding mode (to nearest, ties to even; PRISM has no
   fesetround), as a long. Enemy Territory's myftol is lrintf. */
long lrintf(float x);
long lrint(double x);
float ceilf(float x);
float fabsf(float x);
float fmodf(float x, float y);
double ldexp(double x, int e);
double nextafter(double x, double y);
float ldexpf(float x, int e);
double frexp(double x, int *e);
/* C99. No long double forms (powl, sqrtl...): PRISM has no long double type yet. */
double cbrt(double x);
double erf(double x);
double erfc(double x);
float erff(float x);
float erfcf(float x);
float cbrtf(float x);
double fmin(double x, double y);
double fmax(double x, double y);
float fminf(float x, float y);
float fmaxf(float x, float y);
double fdim(double x, double y);
double nan(const char *tag);
float nanf(const char *tag);
double exp2(double x);
double log1p(double x);
double expm1(double x);
double asinh(double x);
double acosh(double x);
double atanh(double x);
double copysign(double x, double y);
double rint(double x);
double nearbyint(double x);
double remainder(double x, double y);
double fma(double x, double y, double z);
double scalbn(double x, int n);
double scalbln(double x, long n);
double logb(double x);
int ilogb(double x);
double remquo(double x, double y, int *quo);
/* its second argument is a long double in C99; the 80-bit one is not kept here (compile.longDouble) */
double nexttoward(double x, double y);
#ifndef __PRISM_REALMODE__
long long llrint(double x);
long long llround(double x);
#endif
#define FP_ILOGB0 (-2147483647 - 1)
#define FP_ILOGBNAN (-2147483647 - 1)
/* C99's classification (7.12.3), glibc's values. A float is classified as a float: a subnormal one is a normal double. */
#define FP_NAN 0
#define FP_INFINITE 1
#define FP_ZERO 2
#define FP_SUBNORMAL 3
#define FP_NORMAL 4
int __fpclassify(double x);
int __fpclassifyf(float x);
int __signbit(double x);
#define fpclassify(x) (sizeof(x) == sizeof(float) ? __fpclassifyf(x) : __fpclassify(x))
#define isnormal(x) (fpclassify(x) == FP_NORMAL)
#define signbit(x) __signbit(x)
#endif
`;

/*
 * C99's float and long double forms (src/libc/math-forms.js) that MATH_BASE does not declare, written from its
 * double declaration. lgamma and tgamma are declared for <cmath>'s `using ::lgamma;` and have no implementation:
 * a call to one fails to link, by name.
 */
const MATH_FORMS = (() => {
  const lines = [];
  const declared = (n) => new RegExp(`\\b${n}\\(`).test(MATH_BASE);
  for (const name of C99_MATH_FORMS) {
    const m = MATH_BASE.match(new RegExp(`^(.*)\\b${name}\\((.*)\\);$`, 'm'));
    if (!m) throw new Error(`headers.js: <math.h> declares no ${name}`);
    const realmode = name === 'llrint' || name === 'llround';
    for (const [suffix, type] of [['f', 'float'], ['l', 'long double']]) {
      if (declared(name + suffix)) continue;
      const line = `${m[1].replace(/\bdouble\b/g, type)}${name}${suffix}(${m[2].replace(/\bdouble\b/g, type)});`;
      lines.push(realmode ? `#ifndef __PRISM_REALMODE__\n${line}\n#endif` : line);
    }
  }
  lines.push('double lgamma(double x);', 'float lgammaf(float x);', 'long double lgammal(long double x);',
    'double tgamma(double x);', 'float tgammaf(float x);', 'long double tgammal(long double x);');
  return lines.join('\n');
})();
const MATH = MATH_BASE.replace(/#endif\n$/, () => `${MATH_FORMS}\n#endif\n`);
if (MATH === MATH_BASE) throw new Error('headers.js: <math.h> lost its closing #endif');

/* C99's <fenv.h>: one rounding mode, to nearest, and no exception flags; what asks for another is told no. */
const FENV = `
#ifndef _PRISM_FENV_H
#define _PRISM_FENV_H
#define FE_TONEAREST 0
#define FE_DOWNWARD 0x400
#define FE_UPWARD 0x800
#define FE_TOWARDZERO 0xc00
int fegetround(void);
int fesetround(int mode);
#endif
`;

/*
 * C99's <tgmath.h> (7.22): the function of <math.h> whose type the arguments ask for -- float when every one is
 * float, else double. No complex ones, and only the functions <math.h> has in both types.
 */
const TGMATH = `
#ifndef _PRISM_TGMATH_H
#define _PRISM_TGMATH_H
#include <math.h>
#define _PRISM_TG1(fn, x) _Generic((x), float: fn##f, default: fn)(x)
#define _PRISM_TG2(fn, x, y) _Generic((x), float: _Generic((y), float: fn##f, default: fn), default: fn)(x, y)
${'sqrt sin cos tan asin acos atan sinh cosh tanh exp log log2 log10 cbrt ceil floor round trunc fabs'.split(' ').map((f) => `#undef ${f}\n#define ${f}(x) _PRISM_TG1(${f}, x)`).join('\n')}
${'atan2 pow fmod fmin fmax'.split(' ').map((f) => `#undef ${f}\n#define ${f}(x, y) _PRISM_TG2(${f}, x, y)`).join('\n')}
#undef ldexp
#define ldexp(x, e) _Generic((x), float: ldexpf, default: ldexp)(x, e)
#undef lrint
#define lrint(x) _Generic((x), float: lrintf, default: lrint)(x)
#endif
`;

// The i386 values, which is the whole reason this file cannot borrow the host's limits.h.
const LIMITS = `
#define PATH_MAX 4096
#define SSIZE_MAX LONG_MAX
#define NAME_MAX 255

#ifndef _PRISM_LIMITS_H
#define _PRISM_LIMITS_H
#define CHAR_BIT 8
/*
 * The BIGGEST multibyte character in ANY locale, which is why it is a limits.h constant and not a
 * locale one: callers size a stack buffer with it. MB_CUR_MAX, in stdlib.h, is the current locale's
 * value, and PRISM's only locale is "C" -- one byte.
 */
#define MB_LEN_MAX 16
#define SCHAR_MIN (-128)
#define SCHAR_MAX 127
#define UCHAR_MAX 255
#ifdef __CHAR_UNSIGNED__
#define CHAR_MIN 0
#define CHAR_MAX UCHAR_MAX
#else
#define CHAR_MIN SCHAR_MIN
#define CHAR_MAX SCHAR_MAX
#endif
#define SHRT_MIN (-32768)
#define SHRT_MAX 32767
#define USHRT_MAX 65535
#define INT_MIN (-2147483647 - 1)
#define INT_MAX 2147483647
#define UINT_MAX 4294967295U
#define LONG_MIN (-2147483647L - 1L)
#define LONG_MAX 2147483647L
#define ULONG_MAX 4294967295UL
/* C99 (and C++11), as glibc gives them: Dear ImGui's demo takes LLONG_MIN/2 when limits.h has it. */
#define LLONG_MIN (-9223372036854775807LL - 1LL)
#define LLONG_MAX 9223372036854775807LL
#define ULLONG_MAX 18446744073709551615ULL
#endif
`;

const ASSERT = `
#ifndef _PRISM_ASSERT_H
#define _PRISM_ASSERT_H
/*
 * glibc's (2.16 on) condition, transcribed from 2.36's assert.h and features.h: __USE_ISOC11, which
 * _ISOC11_SOURCE, _ISOC2X_SOURCE, _GNU_SOURCE (it sets _ISOC11_SOURCE) or a C11 __STDC_VERSION__ turn
 * on -- so not under gcc -std=gnu89 alone, which a program may test for -- and never in C++, where
 * static_assert is a keyword.
 */
#if !defined(__cplusplus) && (defined(_ISOC11_SOURCE) || defined(_ISOC2X_SOURCE) || defined(_GNU_SOURCE) \
    || (defined(__STDC_VERSION__) && __STDC_VERSION__ >= 201112L))
#undef static_assert
#define static_assert _Static_assert
#endif
#ifdef NDEBUG
#define assert(e) ((void)0)
#else
#include <stdio.h>
void abort(void);
/*
 * WHERE, and WHAT. "assertion failed" on its own means bisecting the program by hand to find out
 * which one -- 156 translation units of PuTTY is where that stopped being tolerable. C99 7.2.1.1
 * requires the text of the expression, the file and the line, and requires them on STDERR: writing
 * them to stdout would also put them into anything that diffs a program's output against gcc's.
 */
#define assert(e) \
    ((e) ? (void)0 \
         : (fprintf(stderr, "%s:%d: assertion failed: %s\\n", __FILE__, __LINE__, #e), abort()))
#endif
#endif
`;

const STDINT = `
#define INT64_C(v)  v ## LL
#define UINT64_C(v) v ## ULL
#define INT32_C(v)  v
#define UINT32_C(v) v ## U

#ifndef _PRISM_STDINT_H
#define _PRISM_STDINT_H
#ifndef _PRISM_INTN_T
#define _PRISM_INTN_T
typedef signed char int8_t;
typedef short int16_t;
typedef int int32_t;
typedef long long int64_t;
#endif
typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef unsigned long long uint64_t;
typedef long long intmax_t;
typedef unsigned long long uintmax_t;
typedef int intptr_t;
typedef unsigned int uintptr_t;
typedef signed char int_fast8_t;
typedef unsigned char uint_fast8_t;
typedef int int_fast16_t;
typedef unsigned int uint_fast16_t;
typedef int int_fast32_t;
typedef unsigned int uint_fast32_t;
typedef long long int_fast64_t;
typedef unsigned long long uint_fast64_t;
typedef signed char int_least8_t;
typedef unsigned char uint_least8_t;
typedef short int_least16_t;
typedef unsigned short uint_least16_t;
typedef int int_least32_t;
typedef unsigned int uint_least32_t;
typedef long long int_least64_t;
typedef unsigned long long uint_least64_t;
#define INT8_MIN (-128)
#define INT8_MAX 127
#define UINT8_MAX 255
#define INT16_MIN (-32768)
#define INT16_MAX 32767
#define UINT16_MAX 65535
#define INT32_MIN (-2147483647 - 1)
#define INT32_MAX 2147483647
#define UINT32_MAX 4294967295U
/*
 * The 64-bit half was missing entirely, which is only visible to a program that NAMES int64_t --
 * every hand-written test and all four game targets use long long directly. csmith names it in the
 * first hundred lines it emits.
 */
#define INT64_MIN  (-9223372036854775807LL - 1)
#define INT64_MAX  9223372036854775807LL
#define UINT64_MAX 18446744073709551615ULL
#define INTMAX_MIN INT64_MIN
#define INTMAX_MAX INT64_MAX
#define UINTMAX_MAX UINT64_MAX
#define INTPTR_MIN INT32_MIN
#define INTPTR_MAX INT32_MAX
#define UINTPTR_MAX UINT32_MAX
#define PTRDIFF_MIN INT32_MIN
#define PTRDIFF_MAX INT32_MAX
#define SIZE_MAX UINT32_MAX
#endif
`;

const STDBOOL = `
#ifndef _PRISM_STDBOOL_H
#define _PRISM_STDBOOL_H
#ifndef __cplusplus
#define bool _Bool
#define true 1
#define false 0
#endif
#define __bool_true_false_are_defined 1
#endif
`;

/*
 * C11's <stdatomic.h>, as macros over plain accesses. That is exact here, not approximate: one thread
 * runs guest code at a time and control changes hands only at a blocking library call
 * (src/runtime/threads.js), so a read-modify-write written out in C is never interleaved with another.
 * The memory orders therefore order nothing and are accepted and ignored. Generic over the pointee
 * type through __typeof__, as the standard's functions are: QuickJS's Atomics object uses them on 8-,
 * 16-, 32- and 64-bit objects.
 */
const STDATOMIC = `
#ifndef _PRISM_STDATOMIC_H
#define _PRISM_STDATOMIC_H
#include <stddef.h>
#include <stdint.h>
typedef enum {
    memory_order_relaxed, memory_order_consume, memory_order_acquire,
    memory_order_release, memory_order_acq_rel, memory_order_seq_cst
} memory_order;
#define ATOMIC_VAR_INIT(v) (v)
#define atomic_init(p, v) ((void)(*(p) = (v)))
#define kill_dependency(y) (y)
#define atomic_thread_fence(o) ((void)(o))
#define atomic_signal_fence(o) ((void)(o))
#define atomic_is_lock_free(p) ((void)(p), 1)
#define ATOMIC_BOOL_LOCK_FREE 2
#define ATOMIC_CHAR_LOCK_FREE 2
#define ATOMIC_SHORT_LOCK_FREE 2
#define ATOMIC_INT_LOCK_FREE 2
#define ATOMIC_LONG_LOCK_FREE 2
#define ATOMIC_LLONG_LOCK_FREE 2
#define ATOMIC_POINTER_LOCK_FREE 2
#define atomic_load(p) (*(p))
#define atomic_load_explicit(p, o) (*(p))
#define atomic_store(p, v) ((void)(*(p) = (v)))
#define atomic_store_explicit(p, v, o) ((void)(*(p) = (v)))
#define __prism_atomic_rmw(p, v, op) __extension__({ __typeof__(*(p)) *__pa_p = (p); \\
    __typeof__(*(p)) __pa_o = *__pa_p; *__pa_p = op(__pa_o, (v)); __pa_o; })
#define __prism_op_xchg(a, b) (b)
#define __prism_op_add(a, b) ((a) + (b))
#define __prism_op_sub(a, b) ((a) - (b))
#define __prism_op_and(a, b) ((a) & (b))
#define __prism_op_or(a, b) ((a) | (b))
#define __prism_op_xor(a, b) ((a) ^ (b))
#define atomic_exchange(p, v) __prism_atomic_rmw(p, v, __prism_op_xchg)
#define atomic_fetch_add(p, v) __prism_atomic_rmw(p, v, __prism_op_add)
#define atomic_fetch_sub(p, v) __prism_atomic_rmw(p, v, __prism_op_sub)
#define atomic_fetch_and(p, v) __prism_atomic_rmw(p, v, __prism_op_and)
#define atomic_fetch_or(p, v) __prism_atomic_rmw(p, v, __prism_op_or)
#define atomic_fetch_xor(p, v) __prism_atomic_rmw(p, v, __prism_op_xor)
#define atomic_exchange_explicit(p, v, o) atomic_exchange(p, v)
#define atomic_fetch_add_explicit(p, v, o) atomic_fetch_add(p, v)
#define atomic_fetch_sub_explicit(p, v, o) atomic_fetch_sub(p, v)
#define atomic_fetch_and_explicit(p, v, o) atomic_fetch_and(p, v)
#define atomic_fetch_or_explicit(p, v, o) atomic_fetch_or(p, v)
#define atomic_fetch_xor_explicit(p, v, o) atomic_fetch_xor(p, v)
#define atomic_compare_exchange_strong(p, e, d) __extension__({ __typeof__(*(p)) *__pa_p = (p); \\
    __typeof__(*(e)) *__pa_e = (e); __typeof__(*(p)) __pa_d = (d); _Bool __pa_r = *__pa_p == *__pa_e; \\
    if (__pa_r) *__pa_p = __pa_d; else *__pa_e = *__pa_p; __pa_r; })
#define atomic_compare_exchange_weak(p, e, d) atomic_compare_exchange_strong(p, e, d)
#define atomic_compare_exchange_strong_explicit(p, e, d, s, f) atomic_compare_exchange_strong(p, e, d)
#define atomic_compare_exchange_weak_explicit(p, e, d, s, f) atomic_compare_exchange_strong(p, e, d)
typedef struct { _Bool __v; } atomic_flag;
#define ATOMIC_FLAG_INIT { 0 }
#define atomic_flag_test_and_set(f) __extension__({ atomic_flag *__pa_f = (f); _Bool __pa_o = __pa_f->__v; __pa_f->__v = 1; __pa_o; })
#define atomic_flag_test_and_set_explicit(f, o) atomic_flag_test_and_set(f)
#define atomic_flag_clear(f) ((void)((f)->__v = 0))
#define atomic_flag_clear_explicit(f, o) atomic_flag_clear(f)
typedef _Atomic(_Bool) atomic_bool;
typedef _Atomic(char) atomic_char;
typedef _Atomic(signed char) atomic_schar;
typedef _Atomic(unsigned char) atomic_uchar;
typedef _Atomic(short) atomic_short;
typedef _Atomic(unsigned short) atomic_ushort;
typedef _Atomic(int) atomic_int;
typedef _Atomic(unsigned int) atomic_uint;
typedef _Atomic(long) atomic_long;
typedef _Atomic(unsigned long) atomic_ulong;
typedef _Atomic(long long) atomic_llong;
typedef _Atomic(unsigned long long) atomic_ullong;
typedef _Atomic(intptr_t) atomic_intptr_t;
typedef _Atomic(uintptr_t) atomic_uintptr_t;
typedef _Atomic(size_t) atomic_size_t;
typedef _Atomic(ptrdiff_t) atomic_ptrdiff_t;
typedef _Atomic(intmax_t) atomic_intmax_t;
typedef _Atomic(uintmax_t) atomic_uintmax_t;
#endif
`;

const FLOATH = `
#ifndef _PRISM_FLOAT_H
#define _PRISM_FLOAT_H
#define FLT_RADIX 2
#define FLT_MANT_DIG 24
#define DBL_MANT_DIG 53
#define FLT_DIG 6
#define DBL_DIG 15
#define DBL_MAX_10_EXP 308
#define DBL_MIN_10_EXP (-307)
#define DBL_MAX_EXP 1024
#define DBL_MIN_EXP (-1021)
#define FLT_MIN_EXP (-125)
#define DBL_MIN_EXP (-1021)
#define FLT_MAX_EXP 128
#define DBL_MAX_EXP 1024
#define FLT_EPSILON 1.19209290e-07F
#define DBL_EPSILON 2.2204460492503131e-16
#define FLT_MAX 3.40282347e+38F
#define DBL_MAX 1.7976931348623157e+308
#define FLT_MIN 1.17549435e-38F
#define DBL_MIN 2.2250738585072014e-308
#define FLT_MAX_10_EXP 38
#define FLT_MIN_10_EXP (-37)
#define FLT_ROUNDS 1
/*
 * long double: i386's x87 extended type as glibc's float.h gives it, or an IEEE double when the
 * program is built as with -mlong-double-64 (compile.longDouble 64). STLport's numeric_limits<long
 * double> names all of them; a program that computes in the x87 type is refused where it does.
 */
#if __SIZEOF_LONG_DOUBLE__ == 8
#define LDBL_MANT_DIG 53
#define LDBL_DIG 15
#define LDBL_MIN_EXP (-1021)
#define LDBL_MAX_EXP 1024
#define LDBL_MIN_10_EXP (-307)
#define LDBL_MAX_10_EXP 308
#define LDBL_EPSILON 2.2204460492503131e-16L
#define LDBL_MAX 1.7976931348623157e+308L
#define LDBL_MIN 2.2250738585072014e-308L
#else
#define LDBL_MANT_DIG 64
#define LDBL_DIG 18
#define LDBL_MIN_EXP (-16381)
#define LDBL_MAX_EXP 16384
#define LDBL_MIN_10_EXP (-4931)
#define LDBL_MAX_10_EXP 4932
#define LDBL_EPSILON 1.08420217248550443401e-19L
#define LDBL_MAX 1.18973149535723176502e+4932L
#define LDBL_MIN 3.36210314311209350626e-4932L
#endif
#endif
`;

const STDARG = `
#ifndef _PRISM_STDARG_H
#define _PRISM_STDARG_H
/*
 * On i386 System V the variadic arguments sit contiguously in memory and va_list is just a pointer
 * into them, so va_arg needs no compiler magic — only pointer arithmetic. __prism_va_start() hands
 * back the buffer the CALLER packed; __prism_va_next() post-increments the walker by the argument's
 * slot size and returns the old position, which is exactly what a dereference wants.
 */
typedef char *va_list;
/* gcc's <stdarg.h> name for it, which glibc's headers and SuperTuxKart's log.hpp spell when __GLIBC__ is defined. */
typedef va_list __gnuc_va_list;
char *__prism_va_start(void);
char *__prism_va_next(va_list *ap, unsigned size);
#define va_start(ap, last) ((ap) = __prism_va_start())
/*
 * va_end EVALUATES its argument. It has nothing to clean up here, but discarding the expression
 * discards its side effects too, and gcc's does not: va-arg-21.c writes va_end(**ap_ptr++) and
 * checks that the pointer moved. The bug was latent until vprintf existed — before that the test
 * could not compile, so it counted as a refusal instead of a wrong answer.
 */
#define va_end(ap) ((void)(ap))
#define va_copy(dst, src) ((dst) = (src))
#define va_arg(ap, type) (*(type *)__prism_va_next(&(ap), sizeof(type)))
#endif
`;

const TIMEH = `#ifndef _PRISM_TIME_H_ALL
#define _PRISM_TIME_H_ALL
/* The whole header guarded: C let a second identical struct tm pass, C++ makes it a second type
   (Chromium B.S.U. reaches <time.h> twice, through <ctime> in a header and in the unit). */
/* size_t, for strftime: a unit may include <time.h> before anything else (MAME 0.37b5's ticker.c). */
#include <stddef.h>
struct tm {
    int tm_sec, tm_min, tm_hour, tm_mday, tm_mon, tm_year, tm_wday, tm_yday, tm_isdst;
    /*
     * glibc's two BSD members (__USE_MISC, on by default): i386 layout, 44 bytes. glibc spells them
     * __tm_gmtoff and __tm_zone when the BSD names are off, and STLport 4.6.2 (time_facets.cpp,
     * which tests the __USE_BSD of the glibc of its day) reads that spelling: both names here.
     */
    union { long tm_gmtoff; long __tm_gmtoff; };
    union { const char *tm_zone; const char *__tm_zone; };
};
#ifndef _PRISM_STRUCT_TIMESPEC
#define _PRISM_STRUCT_TIMESPEC
struct timespec { long tv_sec; long tv_nsec; };
#endif
typedef int clockid_t;
#define CLOCK_REALTIME 0
#define CLOCK_MONOTONIC 1
#define CLOCK_PROCESS_CPUTIME_ID 2
#define CLOCK_THREAD_CPUTIME_ID 3
int clock_gettime(clockid_t clk, struct timespec *tp);
int clock_getres(clockid_t clk, struct timespec *res);
struct tm *localtime(const long *t);
struct tm *gmtime(const long *t);
/* The re-entrant forms fill the caller's struct tm. There is no time zone: tzset has nothing to read. */
struct tm *gmtime_r(const long *t, struct tm *result);
struct tm *localtime_r(const long *t, struct tm *result);
void tzset(void);
/* POSIX's time zone variables. Declared here; DEFINED by the tz environment, which a target that
   uses them names -- every other program keeps the right to its own timezone. */
extern long timezone;
extern char *tzname[2];
char *asctime(const struct tm *tm);
char *asctime_r(const struct tm *tm, char *buf);
char *ctime(const long *t);
char *ctime_r(const long *t, char *buf);
long mktime(struct tm *tm);
double difftime(long a, long b);
size_t strftime(char *s, size_t max, const char *fmt, const struct tm *tm);
struct timezone;
int gettimeofday(struct timeval *tv, struct timezone *tz);
int nanosleep(const struct timespec *req, struct timespec *rem);
int utimes(const char *path, const struct timeval *times);
int futimes(int fd, const struct timeval *times);

#ifndef _PRISM_TIME_H
#define _PRISM_TIME_H
typedef unsigned long clock_t;
typedef long time_t;
/* Watcom's DOS libc counts clock() in milliseconds, stepping by the BIOS tick (src/env/watcom.js). */
#ifdef __WATCOMC__
#define CLOCKS_PER_SEC 1000
#else
#define CLOCKS_PER_SEC 1000000
#endif
#define UCLOCKS_PER_SEC 1000000
clock_t clock(void);
time_t time(time_t *t);

/*
 * DJGPP's own high-resolution clock. MAME 0.1 uses uclock() unless UNIX is defined, so a DJGPP
 * target has to supply it — with DJGPP's real values: uclock_t is 64-bit and UCLOCKS_PER_SEC is the
 * PIT rate, 1193180, which is what a program dividing by it expects.
 */
#ifndef __PRISM_REALMODE__
typedef unsigned long long uclock_t;
#define UCLOCKS_PER_SEC 1193180
uclock_t uclock(void);
#endif
#endif
#endif
`;

const SETJMP = `
#ifndef _PRISM_SETJMP_H
#define _PRISM_SETJMP_H
/*
 * jmp_buf is an ARRAY, as every real setjmp.h makes it, so that \jmp_buf b;\ declares storage and
 * passing it decays to a pointer. PRISM stores two words in it: the shadow-stack frame that called
 * setjmp, and the resume point inside that function.
 */
typedef int jmp_buf[8];
int setjmp(jmp_buf env);
void longjmp(jmp_buf env, int val);
#define setjmp setjmp
/*
 * POSIX's pair, which differs from ISO's only in not saving the signal mask, as setjmp here does not
 * either. Macros, not functions: setjmp must stay the name the emitter intercepts. Lua's
 * POSIX build uses these (ldo.c LUAI_TRY).
 */
#define _setjmp(env) setjmp(env)
#define _longjmp(env, val) longjmp(env, val)
/* The pair that saves the mask when asked (PHP's bailout), in the buffer's last three words: src/env/signals.js. */
int *__prism_sigsave(int *env, int savemask);
int *__prism_sigrestore(int *env);
typedef jmp_buf sigjmp_buf;
#define sigsetjmp(env, savemask) setjmp(__prism_sigsave(env, savemask))
#define siglongjmp(env, val) longjmp(__prism_sigrestore(env), val)
#endif
`;

const ERRNO = `
#ifndef _PRISM_ERRNO_H
#define _PRISM_ERRNO_H
/*
 * A TENTATIVE definition, not an extern. errno has to exist somewhere and no PRISM translation unit
 * defines it; C89's common-symbol rule merges tentative definitions across units by name, which is
 * how libcs of this era did it and how PRISM's linker resolves globals.
 *
 * A plain int, not a TLS accessor: there is one thread inside the guest.
 *
 * (No backticks in this comment on purpose. These header strings are JS template literals, and a
 * backtick inside one ends it -- a trap this file has sprung twice now.)
 */
int errno;
/*
 * Linux/i386 numbering, because that is the ABI PRISM targets. Only the values a program is likely to
 * NAME are here -- SQLite switches on EAGAIN and EINTR, and an undefined one reaches the parser as a
 * bare identifier rather than as a number.
 */
#define EPERM   1
#define ENOENT  2
#define ESRCH   3
#define EINTR   4
#define EIO     5
#define ENXIO   6
#define E2BIG   7
#define ENOEXEC 8
#define EBADF   9
#define ECHILD  10
#define EAGAIN  11
#define EWOULDBLOCK EAGAIN
#define ENOMEM  12
#define EACCES  13
#define EFAULT  14
#define EBUSY   16
#define EEXIST  17
#define EXDEV   18
#define ENODEV  19
#define ENOTDIR 20
#define EISDIR  21
#define EINVAL  22
#define ENFILE  23
#define EMFILE  24
#define ENOTTY  25
#define ETXTBSY 26
#define EFBIG   27
#define ENOSPC  28
#define ESPIPE  29
#define EROFS   30
#define EMLINK  31
#define EPIPE   32
#define EDOM    33
#define ERANGE  34
#define EILSEQ  84
/*
 * The socket errnos, with Linux's i386 numbers -- the ABI PRISM targets, so these are its values and
 * not a plausible set. Quake II's net_udp.c compares errno against ECONNREFUSED and EWOULDBLOCK to
 * decide whether a failed recvfrom is fatal, which is the ordinary way a UDP program of this era
 * tells "no packet" from "the network is broken".
 */
#define ENOTSOCK        88
#define EMSGSIZE        90
#define EPROTONOSUPPORT 93
#define EOPNOTSUPP      95
#define EAFNOSUPPORT    97
#define EADDRINUSE      98
#define EADDRNOTAVAIL   99
#define ENETDOWN        100
#define ENETUNREACH     101
#define ECONNABORTED    103
#define ECONNRESET      104
#define EISCONN         106
#define ENOTCONN        107
#define ECONNREFUSED    111
#define EALREADY        114
#define EINPROGRESS     115
/*
 * The rest of what C++11's <system_error> names (std::errc), read off the oracle's asm-generic/errno-base.h and
 * errno.h; ENOTSUP is glibc's bits/errno.h alias.
 */
#define ENOTBLK         15
#define EIDRM           43
#define ENOSTR          60
#define ETIME           62
#define ENOSR           63
#define ENOLINK         67
#define EPROTO          71
#define EBADMSG         74
#define EDESTADDRREQ    89
#define EPROTOTYPE      91
#define ENOPROTOOPT     92
#define ENETRESET       102
#define ENOBUFS         105
#define EHOSTUNREACH    113
#define ECANCELED       125
#define EOWNERDEAD      130
#define ENOTRECOVERABLE 131
#define ENOMSG          42
#define ENODATA         61
#define ENOTSUP         EOPNOTSUPP
#define EDEADLK 35
#define ENAMETOOLONG 36
#define ENOLCK  37
#define ENOSYS  38
#define ENOTEMPTY 39
#define ELOOP   40
#define EOVERFLOW 75
#define ETIMEDOUT 110
#endif
`;

const FCNTL = `
#ifndef _PRISM_FCNTL_H
#define _PRISM_FCNTL_H
/* Watcom's <fcntl.h> brings open()'s mode bits with it: Abuse's fileman.c, built by wpp386, includes
   <sys/stat.h> only #ifndef __WATCOMC__ and still names S_IRWXU. */
#ifdef __WATCOMC__
#include <sys/stat.h>
#endif
#define O_RDONLY 0
#define O_WRONLY 1
#define O_RDWR   2
#define O_CREAT  0x40
#define O_TRUNC  0x200
#define O_APPEND 0x400
#define O_BINARY 0
#ifdef __WATCOMC__
#define O_TEXT   0
#endif
#define O_EXCL   0x80
#define O_NOFOLLOW 0x20000
#define FNDELAY  O_NONBLOCK
#define O_NDELAY O_NONBLOCK
#define O_NONBLOCK 0x800
#define AT_FDCWD -100
#define AT_SYMLINK_NOFOLLOW 0x100
#define O_NOCTTY 0400
#define O_ACCMODE 3
int open(const char *name, int flags, ...);
int creat(const char *name, unsigned int mode);
int fcntl(int fd, int cmd, ...);
#define F_DUPFD 0
#define F_DUPFD_CLOEXEC 1030
#define F_GETFD 1
#define F_SETFD 2
/* close-on-exec: kept by F_SETFD as the flag of a call that never happens -- nothing here execs */
#define FD_CLOEXEC 1
#define F_GETFL 3
#define F_SETFL 4
#define F_SETLK 6
#define F_SETLKW 7
#define F_GETLK 5
#define F_RDLCK 0
#define F_WRLCK 1
#define F_UNLCK 2
struct flock { short l_type; short l_whence; long l_start; long l_len; int l_pid; };
#endif
`;


/*
 * dirent.h -- d_name, and d_type always DT_UNKNOWN.
 *
 * The other members are not omitted for brevity: this host has no inodes and no directory offsets,
 * so d_ino and d_off could only be invented. d_type is there because ScummVM 0.10.0's posix-fs.cpp
 * reads it, and DT_UNKNOWN is an answer glibc gives too (on filesystems that do not record a type):
 * the reader must then stat() the entry, which is what that code does.
 */
const DIRENT = `
#ifndef _PRISM_DIRENT_H
#define _PRISM_DIRENT_H
/* d_ino after the two older fields, so their offsets stay (src/env/kernel.js PRISM_DIRENT); the low 32 bits. */
struct dirent { char d_name[256]; unsigned char d_type; unsigned long d_ino; };
/* glibc's: no d_namlen field, so the name's length is measured. */
#define _D_EXACT_NAMLEN(d) (strlen((d)->d_name))
#define _D_ALLOC_NAMLEN(d) (sizeof (d)->d_name)
#define DT_UNKNOWN 0
#define DT_FIFO 1
#define DT_CHR 2
#define DT_DIR 4
#define DT_BLK 6
#define DT_REG 8
#define DT_LNK 10
#define DT_SOCK 12
typedef struct __prism_DIR DIR;
DIR *opendir(const char *path);
struct dirent *readdir(DIR *d);
int closedir(DIR *d);
void rewinddir(DIR *d);
long telldir(DIR *d);
void seekdir(DIR *d, long pos);
int dirfd(DIR *d);
int scandir(const char *path, struct dirent ***list, int (*filter)(const struct dirent *), int (*compar)(const struct dirent **, const struct dirent **));
int alphasort(const struct dirent **a, const struct dirent **b);
#endif
`;


/*
 * dlfcn.h. The flags are glibc's values; nothing here acts on them, because nothing is loaded --
 * see src/env/dl.js for why a program can still dlopen part of itself.
 */
const DLFCN = `
#ifndef _PRISM_DLFCN_H
#define _PRISM_DLFCN_H
#define RTLD_LAZY   0x0001
#define RTLD_NOW    0x0002
#define RTLD_NOLOAD 0x0004
#define RTLD_GLOBAL 0x0100
#define RTLD_LOCAL  0x0000
#define RTLD_NODELETE 0x1000
#define RTLD_DEEPBIND 0x0008
void *dlopen(const char *path, int flags);
void *dlsym(void *handle, const char *name);
int   dlclose(void *handle);
char *dlerror(void);
#endif
`;

/*
 * mntent.h, for the one thing Quake II uses it for: walking /etc/mtab to find a mounted CD-ROM.
 * There are no mounts here, so setmntent reports none and the search finds nothing -- which is the
 * same outcome as a machine with no CD in the drive, and the program handles that.
 */
const MNTENT = `
#ifndef _PRISM_MNTENT_H
#define _PRISM_MNTENT_H
#include <stdio.h>
struct mntent { char *mnt_fsname, *mnt_dir, *mnt_type, *mnt_opts; int mnt_freq, mnt_passno; };
FILE *setmntent(const char *file, const char *mode);
struct mntent *getmntent(FILE *stream);
int endmntent(FILE *stream);
#endif
`;

/*
 * locale.h. There is ONE locale here and it is the C locale, so localeconv answers with the C
 * locale's own values -- a full stop for the decimal point and nothing else set. That is not a
 * placeholder: it is what a program in setlocale(LC_ALL, "C") is entitled to read, and Lua reads
 * exactly one field of it (lconv->decimal_point, to know how to print a number).
 */
/* GNU gettext's interface, which glibc carries itself (no -lintl on Linux). */
const LIBINTL_H = `
#ifndef _PRISM_LIBINTL_H
#define _PRISM_LIBINTL_H
/* glibc's libintl.h includes <locale.h>: programs get LC_MESSAGES from it. */
#include <locale.h>
#ifdef __cplusplus
extern "C" {
#endif
char *gettext(const char *msgid);
char *dgettext(const char *domainname, const char *msgid);
char *dcgettext(const char *domainname, const char *msgid, int category);
char *ngettext(const char *msgid1, const char *msgid2, unsigned long n);
char *dngettext(const char *domainname, const char *msgid1, const char *msgid2, unsigned long n);
char *dcngettext(const char *domainname, const char *msgid1, const char *msgid2, unsigned long n, int category);
char *textdomain(const char *domainname);
char *bindtextdomain(const char *domainname, const char *dirname);
char *bind_textdomain_codeset(const char *domainname, const char *codeset);
#ifdef __cplusplus
}
#endif
#endif
`;

const LOCALE_H = `
#ifndef _PRISM_LOCALE_H
#define _PRISM_LOCALE_H
#define LC_ALL      6
#define LC_COLLATE  3
#define LC_CTYPE    0
#define LC_MONETARY 4
#define LC_NUMERIC  1
#define LC_TIME     2
#define LC_MESSAGES 5
struct lconv {
    char *decimal_point, *thousands_sep, *grouping;
    char *int_curr_symbol, *currency_symbol, *mon_decimal_point, *mon_thousands_sep;
    char *mon_grouping, *positive_sign, *negative_sign;
    char int_frac_digits, frac_digits, p_cs_precedes, p_sep_by_space;
    char n_cs_precedes, n_sep_by_space, p_sign_posn, n_sign_posn;
    char int_p_cs_precedes, int_p_sep_by_space, int_n_cs_precedes, int_n_sep_by_space, int_p_sign_posn, int_n_sign_posn;
};
char *setlocale(int category, const char *locale);
struct lconv *localeconv(void);
/* POSIX 2008; __locale_t is glibc's own name for the type, which libstdc++'s c++locale.h uses. */
typedef struct __locale_struct *__locale_t;
typedef __locale_t locale_t;
#define LC_CTYPE_MASK    (1 << LC_CTYPE)
#define LC_NUMERIC_MASK  (1 << LC_NUMERIC)
#define LC_TIME_MASK     (1 << LC_TIME)
#define LC_COLLATE_MASK  (1 << LC_COLLATE)
#define LC_MONETARY_MASK (1 << LC_MONETARY)
#define LC_MESSAGES_MASK (1 << LC_MESSAGES)
#define LC_ALL_MASK      (LC_CTYPE_MASK | LC_NUMERIC_MASK | LC_TIME_MASK | LC_COLLATE_MASK | LC_MONETARY_MASK | LC_MESSAGES_MASK)
#define LC_GLOBAL_LOCALE ((locale_t)-1L)
locale_t newlocale(int category_mask, const char *locale, locale_t base);
locale_t duplocale(locale_t locobj);
void freelocale(locale_t locobj);
locale_t uselocale(locale_t newloc);
#endif
`;

const UNISTD = `
#ifndef _PRISM_UNISTD_H
#define _PRISM_UNISTD_H
/* glibc's values for what clock_gettime does here (PHP's hrtime() asks before it calls). */
#define _POSIX_TIMERS 200809L
#define _POSIX_MONOTONIC_CLOCK 0
#include <stddef.h>
#include <sys/types.h>
#include <getopt.h>
int close(int fd);
ssize_t read(int fd, void *dst, size_t n);
ssize_t write(int fd, const void *src, size_t n);
ssize_t pread(int fd, void *dst, size_t n, off_t off);
ssize_t pwrite(int fd, const void *src, size_t n, off_t off);
int unlink(const char *name);
void _exit(int code);
int access(const char *path, int mode);
int eaccess(const char *path, int mode);
int getuid(void); int geteuid(void); int getgid(void); int getegid(void);
int setuid(int uid); int seteuid(int uid); int setgid(int gid); int setegid(int gid);
int setreuid(int r, int e); int setregid(int r, int e);
char *getcwd(char *buf, size_t size);
char *_getcwd(char *buf, int size);   /* MSVC's spelling; see _stricmp above. */
int ftruncate(int fd, off_t len);
int truncate(const char *path, off_t len);
int fchmod(int fd, mode_t mode);
int fchown(int fd, uid_t owner, gid_t group);
int rmdir(const char *path);
int geteuid(void);
/* Processes, descriptors and links. There is one process and no kernel: fork fails with ENOSYS, as
   on a system without it, and a program that checks -- every one must -- goes on. pipe works, between
   the threads of the one process (src/env/stdio.js). */
int pipe(int fd[2]);
int fork(void);
int dup(int fd);
int dup2(int from, int to);
int symlink(const char *target, const char *path);
int link(const char *from, const char *to);
int chown(const char *path, int owner, int group);
int execvp(const char *file, char *const argv[]);
int execv(const char *path, char *const argv[]);
char *getlogin(void);
int execve(const char *path, char *const argv[], char *const envp[]);
#ifdef _GNU_SOURCE
extern char **environ;
#endif
int execl(const char *path, const char *arg, ...);
int execle(const char *path, const char *arg, ...);
int getdtablesize(void);
int gettid(void);
int execlp(const char *file, const char *arg, ...);
int getuid(void);
int getgid(void);
int getpid(void);
long syscall(long number, ...);
int getentropy(void *buf, size_t len);
int getpagesize(void);
int readlink(const char *path, char *buf, size_t n);
int usleep(unsigned int usec);
unsigned int sleep(unsigned int seconds);
/* Rings in a process whose kernel delivers signals; alone, accepted and never rings. */
unsigned int alarm(unsigned int seconds);
/* Returns when a signal's handler has; alone, where none is delivered, refused with ENOSYS. */
int pause(void);
/*
 * The one process: pid 1, so its parent is 0 and it leads its own group and session (setsid is
 * EPERM for a group leader, as POSIX says). It is root, in group 0 only. It has no terminal: isatty
 * answers no, so ttyname and tc[gs]etpgrp fail with ENOTTY.
 */
int getppid(void);
int getpgrp(void);
int getpgid(int pid);
int setpgid(int pid, int pgid);
int setpgrp(void);
int getsid(int pid);
int setsid(void);
int getgroups(int size, unsigned int list[]);
int setgroups(size_t size, const unsigned int *list);
int initgroups(const char *user, unsigned int group);
char *ttyname(int fd);
int tcgetpgrp(int fd);
int tcsetpgrp(int fd, int pgrp);
int fchdir(int fd);
int chroot(const char *path);
int lchown(const char *path, int owner, int group);
int nice(int inc);
/* glibc's names and the answers it gives for its own root directory */
long pathconf(const char *path, int name);
long fpathconf(int fd, int name);
#define _PC_LINK_MAX 0
#define _PC_MAX_CANON 1
#define _PC_MAX_INPUT 2
#define _PC_NAME_MAX 3
#define _PC_PATH_MAX 4
#define _PC_PIPE_BUF 5
#define _PC_CHOWN_RESTRICTED 6
#define _PC_NO_TRUNC 7
#define _PC_VDISABLE 8
size_t confstr(int name, char *buf, size_t len);
#define _CS_PATH 0
int isatty(int fd);
int fsync(int fd);
int fdatasync(int fd);
long sysconf(int name);
/* XSI: swaps each pair of bytes; n odd leaves the last byte alone. */
void swab(const void *from, void *to, ssize_t n);
#define _SC_CLK_TCK 2
#define _SC_PAGESIZE 30
#define _SC_PAGE_SIZE 30
#define _SC_NPROCESSORS_CONF 83
#define _SC_NPROCESSORS_ONLN 84
#define _SC_PHYS_PAGES 85
#define _SC_AVPHYS_PAGES 86
#define _SC_GETPW_R_SIZE_MAX 70
#define STDIN_FILENO 0
#define STDOUT_FILENO 1
#define STDERR_FILENO 2
#define F_OK 0
#define X_OK 1
#define W_OK 2
#define R_OK 4
#endif
`;

const PCH = `
#ifndef _PRISM_PC_H
#define _PRISM_PC_H
/*
 * DJGPP's own pc.h defines these as GNU inline assembly, because on real hardware they are two
 * instructions. PRISM supplies the header, so it declares them as functions and implements them in
 * src/env/ports.js -- the same move as supplying stdio.h, and it is what keeps inline assembly off
 * the critical path.
 *
 * Measured before deciding: neither MAME's msdos.c nor Quake's sys_dos.c contains one asm statement
 * of its own. Every port access in both goes through this header.
 */
int inportb(int port);
int inportw(int port);
void outportb(int port, int value);
void outportw(int port, int value);
unsigned long inportl(int port);
void outportl(int port, unsigned long value);
void ScreenClear(void);
void ScreenSetCursor(int row, int col);
int inp(int port);
int outp(int port, int value);
/*
 * getche and getwd, the two DOS/BSD spellings Quake's sys_dos.c reaches for. getwd is getcwd with no
 * size argument -- the reason it was removed from POSIX -- so the buffer is assumed large enough,
 * which is what the caller assumed too.
 */
int getche(void);
char *getwd(char *buf);
/*
 * enable/disable are DJGPP's sti and cli. There are no interrupts to mask here -- a handler runs
 * only when this host calls it -- so they are declared for the programs that bracket critical
 * sections with them and do nothing, which is the truthful answer rather than a convenient one.
 */
void enable(void);
void disable(void);
#endif
`;

const CTYPE = `
#ifndef _PRISM_CTYPE_H
#define _PRISM_CTYPE_H
/*
 * The C locale, and only the C locale. Every one of these is a pure function of a byte value, so
 * they are declared here and implemented in the runtime rather than as the lookup-table macros a
 * real libc uses -- a table would have to live in guest memory for a program that takes their
 * address, and nothing does.
 */
#ifdef __linux__
/*
 * glibc's class bits, with its values on i386 (_ISbit, little-endian): STLport's ctype_base::mask
 * is made of them (stl/c_locale.h, _STLP_USE_GLIBC) and its own table classifies with them.
 */
enum {
  _ISupper = 256, _ISlower = 512, _ISalpha = 1024, _ISdigit = 2048, _ISxdigit = 4096, _ISspace = 8192,
  _ISprint = 16384, _ISgraph = 32768, _ISblank = 1, _IScntrl = 2, _ISpunct = 4, _ISalnum = 8
};
#endif
int isalnum(int c);
int isalpha(int c);
int iscntrl(int c);
int isdigit(int c);
int isgraph(int c);
int islower(int c);
int isprint(int c);
int ispunct(int c);
int isspace(int c);
int isupper(int c);
int isxdigit(int c);
int isascii(int c);
int isblank(int c);
int tolower(int c);
int toupper(int c);
#endif
`;

/*
 * <sys/uio.h>: scatter/gather I/O. ScummVM 0.6.1's common/stdafx.h includes it on every Unix and
 * calls neither function; declared with glibc's struct iovec so that a program which does gets the
 * layout it expects, and left unimplemented until one does.
 */
const SYS_UIO = `
#ifndef _PRISM_SYS_UIO_H
#define _PRISM_SYS_UIO_H
#include <sys/types.h>
struct iovec { void *iov_base; size_t iov_len; };
ssize_t readv(int fd, const struct iovec *iov, int iovcnt);
ssize_t writev(int fd, const struct iovec *iov, int iovcnt);
#endif
`;

const SYS_TYPES = `
#ifndef _PRISM_SYS_TYPES_H
#define _PRISM_SYS_TYPES_H
#include <stddef.h>
#ifdef __linux__
#include <endian.h>
#endif
/*
 * i386 System V widths. off_t is 32-bit here rather than the 64-bit largefile variant, because that
 * is what a 1990s i386 build saw and PRISM targets that ABI; a program wanting large files would
 * define _FILE_OFFSET_BITS and get a different type from a real libc, which is a decision to make
 * when a program actually asks for it.
 */
/*
 * fd_set lives HERE, not in <sys/time.h>, because that is where the platforms being emulated put it:
 * Solaris and Linux both reach it through <sys/types.h> (by way of <sys/select.h>), and a program
 * that includes only <sys/socket.h> still expects the type. Quake II's Solaris net_udp.c is the one
 * that found this -- a plain 'fd_set fdset;' inside NET_Sleep, with no include that this set connected to
 * the definition, so the parse failed on the declaration and named the variable rather than the type.
 */
/*
 * The BSD spellings, which glibc puts here too. Jump n Bump's own packer declares its directory
 * entry with u_int32_t, and a program using the name its platform offers is not doing anything
 * unusual -- the gap was PRISM's. Sized for the i386 ABI, like everything else in this header.
 */
typedef unsigned char u_int8_t;
typedef unsigned short u_int16_t;
typedef unsigned int u_int32_t;
/* ...and the signed sized integers, as glibc's <sys/types.h> declares them too (Ogg's os_types.h on Linux); one
   definition with <stdint.h>'s. The 64-bit ones only where the ABI has a 64-bit integer: a real-mode model has
   no long long, and a DOS program that includes <sys/types.h> must still parse (tools/gate-bundle.mjs). */
#ifndef __PRISM_REALMODE__
typedef unsigned long long u_int64_t;
#ifndef _PRISM_INTN_T
#define _PRISM_INTN_T
typedef signed char int8_t;
typedef short int16_t;
typedef int int32_t;
typedef long long int64_t;
#endif
#endif
typedef unsigned char u_char;
typedef unsigned short u_short;
typedef unsigned int u_int;
typedef unsigned long u_long;
/* glibc's System V names (__USE_MISC, gcc's default): GLEW's glxew.h writes uint */
typedef unsigned short ushort;
typedef unsigned int uint;
typedef unsigned long ulong;
#define FD_SETSIZE 1024
typedef struct { unsigned long fds_bits[FD_SETSIZE / 32]; } fd_set;
/*
 * ...and 'struct timeval' with it, guarded, because <sys/time.h> defines it too and a program may
 * include both. A real libc does exactly this with __timeval_defined. POSIX puts the type in
 * <sys/select.h>, which is what <sys/types.h> pulls in on Solaris -- and Quake II's
 * solaris/net_udp.c declares a plain 'struct timeval timeout;' in NET_Sleep having included neither.
 */
#ifndef _PRISM_TIMEVAL_DEFINED
#define _PRISM_TIMEVAL_DEFINED
struct timeval { long tv_sec; long tv_usec; };
#endif
#define FD_ZERO(s)    do { int __i; for (__i = 0; __i < FD_SETSIZE / 32; __i++) (s)->fds_bits[__i] = 0; } while (0)
#define FD_SET(f, s)   ((s)->fds_bits[(f) / 32] |= (1UL << ((f) % 32)))
#define FD_CLR(f, s)   ((s)->fds_bits[(f) / 32] &= ~(1UL << ((f) % 32)))
#define FD_ISSET(f, s) (((s)->fds_bits[(f) / 32] & (1UL << ((f) % 32))) != 0)

typedef int pid_t;
typedef long off_t;
typedef long ssize_t;
typedef unsigned int mode_t;
typedef unsigned int uid_t;
typedef unsigned int gid_t;
typedef unsigned long dev_t;
typedef unsigned long ino_t;
typedef unsigned int nlink_t;
typedef long blksize_t;
typedef long blkcnt_t;
typedef long time_t;
typedef unsigned int useconds_t;
typedef long suseconds_t;
#ifndef __PRISM_REALMODE__
typedef long long off64_t;
#endif
#endif
`;

const SYS_STAT = `
#ifndef _PRISM_SYS_STAT_H
#define _PRISM_SYS_STAT_H
#include <sys/types.h>
#ifndef _PRISM_STRUCT_TIMESPEC
#define _PRISM_STRUCT_TIMESPEC
struct timespec { long tv_sec; long tv_nsec; };
#endif
struct stat {
    dev_t     st_dev;
    ino_t     st_ino;
    mode_t    st_mode;
    nlink_t   st_nlink;
    uid_t     st_uid;
    gid_t     st_gid;
    dev_t     st_rdev;
    off_t     st_size;
    blksize_t st_blksize;
    blkcnt_t  st_blocks;
    /* POSIX.1-2008's nanosecond times, as glibc lays them; the second-only names are macros onto them. */
    struct timespec st_atim;
    struct timespec st_mtim;
    struct timespec st_ctim;
};
#define st_atime st_atim.tv_sec
#define st_mtime st_mtim.tv_sec
#define st_ctime st_ctim.tv_sec
#define S_IFMT   0170000
#define S_IFREG  0100000
#define S_IFDIR  0040000
#define S_IFCHR  0020000
#define S_ISREG(m)  (((m) & S_IFMT) == S_IFREG)
#define S_ISDIR(m)  (((m) & S_IFMT) == S_IFDIR)
#define S_ISCHR(m)  (((m) & S_IFMT) == S_IFCHR)
#define S_IFLNK  0120000
#ifndef S_IFBLK
#define S_IFBLK  0060000
#define S_IFIFO  0010000
#define S_IFSOCK 0140000
#endif
#ifndef S_ISBLK
#define S_ISBLK(m)  (((m) & S_IFMT) == S_IFBLK)
#define S_ISFIFO(m) (((m) & S_IFMT) == S_IFIFO)
#define S_ISSOCK(m) (((m) & S_IFMT) == S_IFSOCK)
#endif
#ifndef S_ISLNK
#define S_ISLNK(m)  (((m) & S_IFMT) == S_IFLNK)
#endif
#ifndef S_IWOTH
#define S_IRGRP 0040
#define S_IWGRP 0020
#define S_IXGRP 0010
#define S_IRWXG 0070
#define S_IROTH 0004
#define S_IWOTH 0002
#define S_IXOTH 0001
#define S_IRWXO 0007
#define S_ISUID 04000
#define S_ISGID 02000
#define S_ISVTX 01000
#endif
#define S_ISLNK(m)  (((m) & S_IFMT) == S_IFLNK)
#define S_IRUSR 0400
#define S_IWUSR 0200
#define S_IXUSR 0100
/* glibc's old BSD names for them (__USE_MISC). */
#define S_IREAD S_IRUSR
#define S_IWRITE S_IWUSR
#define S_IEXEC S_IXUSR
#define S_IRWXU 0700
int stat(const char *path, struct stat *st);
int fstat(int fd, struct stat *st);
#define UTIME_NOW 0x3fffffff
#define UTIME_OMIT 0x3ffffffe
int futimens(int fd, const struct timespec times[2]);
int utimensat(int dirfd, const char *path, const struct timespec times[2], int flags);
int lstat(const char *path, struct stat *st);
int mkdir(const char *path, mode_t mode);
int mknod(const char *path, mode_t mode, int dev);
int mkfifo(const char *path, mode_t mode);
int chmod(const char *path, mode_t mode);
mode_t umask(mode_t mask);
#endif
`;

const SYS_MMAN = `
#ifndef _PRISM_SYS_MMAN_H
#define _PRISM_SYS_MMAN_H
#include <sys/types.h>
#define PROT_NONE  0
#define PROT_READ  1
#define PROT_WRITE 2
#define PROT_EXEC  4
#define MAP_SHARED  1
#define MAP_PRIVATE 2
#define MAP_ANONYMOUS 0x20
#ifndef MS_SYNC
#define MS_ASYNC 1
#define MS_INVALIDATE 2
#define MS_SYNC 4
#endif
/* glibc's older spelling, the one BSD code writes. */
#define MAP_ANON MAP_ANONYMOUS
/* MAP_FILE is 0 on Linux -- a mapping is file-backed unless MAP_ANONYMOUS says otherwise. Quake's
   snd_linux.c writes MAP_FILE|MAP_SHARED when it mmaps /dev/dsp, which is how it went missing. */
#define MAP_FILE 0
#define MAP_FAILED ((void *) -1)
void *mmap(void *addr, size_t len, int prot, int flags, int fd, off_t off);
int munmap(void *addr, size_t len);
#define MREMAP_MAYMOVE 1
#define MREMAP_FIXED 2
void *mremap(void *addr, size_t from, size_t to, int flags);
int mprotect(void *addr, size_t len, int prot);
int msync(void *addr, size_t len, int flags);
#endif
`;

/*
 * glibc's x86 port I/O. The process is root (see unistd.h), so ioperm and iopl are granted; what
 * answers on the bus is nothing -- no card is fitted, so a read floats high (0xFF) and a write is
 * lost. Chocolate Doom's native OPL driver gets its ports this way, finds no chip, and moves on.
 */
const SYS_IO = `
#ifndef _PRISM_SYS_IO_H
#define _PRISM_SYS_IO_H
int ioperm(unsigned long from, unsigned long num, int turn_on);
int iopl(int level);
unsigned char inb(unsigned short port);
unsigned short inw(unsigned short port);
unsigned int inl(unsigned short port);
void outb(unsigned char value, unsigned short port);
void outw(unsigned short value, unsigned short port);
void outl(unsigned int value, unsigned short port);
#endif
`;

/* The Linux console's ioctl numbers (linux/kd.h) a program names: KIOCSOUND drives the PC speaker. */
const LINUX_KD = `
#ifndef _PRISM_LINUX_KD_H
#define _PRISM_LINUX_KD_H
#define KIOCSOUND 0x4B2F
#define KDMKTONE  0x4B30
#define CLOCK_TICK_RATE 1193180
#endif
`;

const SYS_IOCTL = `
#ifndef _PRISM_SYS_IOCTL_H
#define _PRISM_SYS_IOCTL_H
int ioctl(int fd, unsigned long request, ...);
/* A terminal's size (asm-generic/termios.h). There is no terminal: TIOCGWINSZ fails with ENOTTY. */
struct winsize { unsigned short ws_row, ws_col, ws_xpixel, ws_ypixel; };
#define TIOCGWINSZ 0x5413
#define TIOCSWINSZ 0x5414
/* Linux's request numbers for a terminal line (asm-generic/ioctls.h), for programs that name them. */
#ifndef TIOCMGET
#define TIOCOUTQ 0x5411
#define TIOCMGET 0x5415
#define TIOCMBIS 0x5416
#define TIOCMBIC 0x5417
#define TIOCMSET 0x5418
#define FIONREAD 0x541B
#define FIONBIO 0x5421
#define TIOCSBRK 0x5427
#define TIOCCBRK 0x5428
#define TIOCM_DTR 0x002
#define TIOCM_RTS 0x004
#define TIOCM_CTS 0x020
#define TIOCM_CD 0x040
#define TIOCM_RNG 0x080
#define TIOCM_RI TIOCM_RNG
#define TIOCM_DSR 0x100
#endif
#ifndef SIOCGIFCONF
#define SIOCGIFCONF 0x8912
#define SIOCGIFFLAGS 0x8913
#define SIOCGIFADDR 0x8915
#define SIOCGIFBRDADDR 0x8919
#define SIOCGIFNETMASK 0x891b
#define SIOCGIFHWADDR 0x8927
#define SIOCGIFINDEX 0x8933
#endif
#endif
`;

const XLIB = `
#ifndef _PRISM_XLIB_H
#define _PRISM_XLIB_H
/* as the real one does: a client reaches fd_set and the sized types through it (Doom 3's sys/linux/input.cpp) */
#include <sys/types.h>
/*
 * Xlib, declared for a host that implements the LIBRARY and not the protocol -- see src/env/x11.js.
 * Measured, not speculative: the games' platform layers (Doom's i_video.c first), then the core
 * drawing requests textbook clients make (the section at the end, src/env/x11-draw.js).
 *
 * The struct layouts here and the offsets in x11.js are one thing written twice. Changing either
 * without the other is a silent bug, which is why both say so.
 */
/* X.h's resource id, the type every one below is (GLEW's glxew.h declares GLXDrawable as an XID) */
typedef unsigned long XID;
typedef struct _XDisplay Display;
typedef unsigned long Window;
typedef unsigned long Drawable;
typedef unsigned long Colormap;
typedef unsigned long Pixmap;
typedef unsigned long Cursor;
typedef unsigned long Atom;
typedef unsigned long VisualID;
typedef unsigned long KeySym;
typedef unsigned long Time;
typedef struct _XGC *GC;
struct _XVisual {
    void *ext_data;
    VisualID visualid;
#if defined(__cplusplus)
    int c_class;     /* as Xlib.h spells it for C++ */
#else
    int class;
#endif
    unsigned long red_mask, green_mask, blue_mask;
    int bits_per_rgb;
    int map_entries;
};
typedef struct _XVisual Visual;
typedef int Status;
/* an extension's numbers on this display (XInitExtension, XAddExtension), and Xlib's untyped pointer */
typedef char *XPointer;
typedef struct _XExtCodes { int extension, major_opcode, first_event, first_error; } XExtCodes;
XExtCodes *XInitExtension(Display *dpy, const char *name);
int XGetErrorDatabaseText(Display *dpy, const char *name, const char *message, const char *default_string, char *buf, int length);
typedef int Bool;

/*
 * XImage as Xlib.h declares it, 88 bytes on i386 with the table of the image's own routines after
 * obdata. Xutil.h reaches XDestroyImage, XGetPixel, XPutPixel, XSubImage and XAddPixel through that
 * table; here they stay functions (below), and x11.js fills the table with them all the same.
 */
typedef struct _XImage {
    int width, height;
    int xoffset;
    int format;
    char *data;
    int byte_order;
    int bitmap_unit;
    int bitmap_bit_order;
    int bitmap_pad;
    int depth;
    int bytes_per_line;
    int bits_per_pixel;
    unsigned long red_mask, green_mask, blue_mask;
    XPointer obdata;
    struct funcs {
        struct _XImage *(*create_image)(struct _XDisplay *, Visual *, unsigned int, int, int, char *, unsigned int,
                                        unsigned int, int, int);
        int (*destroy_image)(struct _XImage *);
        unsigned long (*get_pixel)(struct _XImage *, int, int);
        int (*put_pixel)(struct _XImage *, int, int, unsigned long);
        struct _XImage *(*sub_image)(struct _XImage *, int, int, unsigned int, unsigned int);
        int (*add_pixel)(struct _XImage *, long);
    } f;
} XImage;
unsigned long XGetPixel(XImage *img, int x, int y);
XImage *XSubImage(XImage *img, int x, int y, unsigned int width, unsigned int height);
int XAddPixel(XImage *img, long value);

typedef struct {
    Visual *visual;
    VisualID visualid;
    int screen;
    int depth;
#if defined(__cplusplus)
    int c_class;     /* as Xlib.h spells it for C++ */
#else
    int class;
#endif
    unsigned long red_mask, green_mask, blue_mask;
    int colormap_size;
    int bits_per_rgb;
} XVisualInfo;

typedef struct {
    unsigned long pixel;
    unsigned short red, green, blue;
    char flags;
    char pad;
} XColor;

typedef struct {
    Pixmap background_pixmap;
    unsigned long background_pixel;
    Pixmap border_pixmap;
    unsigned long border_pixel;
    int bit_gravity, win_gravity, backing_store;
    unsigned long backing_planes, backing_pixel;
    Bool save_under;
    long event_mask, do_not_propagate_mask;
    Bool override_redirect;
    Colormap colormap;
    Cursor cursor;
} XSetWindowAttributes;

typedef struct { int function; unsigned long plane_mask, foreground, background;
                 int line_width, line_style, cap_style, join_style, fill_style, fill_rule;
                 int arc_mode; Pixmap tile, stipple; int ts_x_origin, ts_y_origin;
                 unsigned long font; int subwindow_mode; Bool graphics_exposures;
                 int clip_x_origin, clip_y_origin; Pixmap clip_mask;
                 int dash_offset; char dashes; } XGCValues;

typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window, root, subwindow; Time time; int x, y, x_root, y_root;
                 unsigned int state, keycode; Bool same_screen; } XKeyEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window, root, subwindow; Time time; int x, y, x_root, y_root;
                 unsigned int state, button; Bool same_screen; } XButtonEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window, root, subwindow; Time time; int x, y, x_root, y_root;
                 unsigned int state; char is_hint; Bool same_screen; } XMotionEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window; int x, y, width, height, count; } XExposeEvent;

typedef struct {
    int type;
    unsigned long serial;
    Bool send_event;
    Display *display;
    Window event, window;
    int x, y, width, height, border_width;
    Window above;
    Bool override_redirect;
} XConfigureEvent;

typedef struct {
    int type;
    unsigned long serial;
    Bool send_event;
    Display *display;
    Window parent, window;
    int x, y, width, height, border_width;
    Bool override_redirect;
} XCreateWindowEvent;

/*
 * A CLIENT MESSAGE, which is how a window manager tells a client to close itself: the client interns
 * WM_DELETE_WINDOW, asks for it with XSetWMProtocols, and the manager sends it here. Quake's SUN
 * driver answers it with Host_Quit_f -- its Linux driver never asks, so this arrived with the SUN
 * platform layer.
 */
typedef struct {
    int type;
    unsigned long serial;
    Bool send_event;
    Display *display;
    Window window;
    Atom message_type;
    int format;
    union { char b[20]; short s[10]; long l[5]; } data;
} XClientMessageEvent;

/* Focus, selections and properties (Xlib's i386 layouts): the clipboard protocol, which Blender's GHOST speaks. */
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window; int mode; int detail; } XFocusChangeEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window owner, requestor; Atom selection, target, property; Time time; } XSelectionRequestEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window requestor; Atom selection, target, property; Time time; } XSelectionEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window; Atom selection; Time time; } XSelectionClearEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window; Atom atom; Time time; int state; } XPropertyEvent;

/* The fields every event begins with (Xlib's i386 layout): XANY_WINDOW in x11.js is its window. */
typedef struct { int type; unsigned long serial; Bool send_event; Display *display; Window window; } XAnyEvent;
/* The pointer crossing a window's edge, and the window tree's structure events (src/env/x11-windows.js). */
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window, root, subwindow; Time time; int x, y, x_root, y_root;
                 int mode, detail; Bool same_screen, focus; unsigned int state; } XCrossingEvent;
typedef XCrossingEvent XEnterWindowEvent;
typedef XCrossingEvent XLeaveWindowEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window event, window; } XDestroyWindowEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window event, window; Bool from_configure; } XUnmapEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window event, window; Bool override_redirect; } XMapEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window parent, window; } XMapRequestEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window event, window, parent; int x, y; Bool override_redirect; } XReparentEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window; char key_vector[32]; } XKeymapEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display;
                 Window window; int request; int first_keycode; int count; } XMappingEvent;
typedef union _XEvent {
    int type;
    XAnyEvent xany;
    XKeyEvent xkey;
    XButtonEvent xbutton;
    XMotionEvent xmotion;
    XExposeEvent xexpose;
    XConfigureEvent xconfigure;
    XCreateWindowEvent xcreatewindow;
    XClientMessageEvent xclient;
    XFocusChangeEvent xfocus;
    XSelectionRequestEvent xselectionrequest;
    XSelectionEvent xselection;
    XSelectionClearEvent xselectionclear;
    XPropertyEvent xproperty;
    XCrossingEvent xcrossing;
    XDestroyWindowEvent xdestroywindow;
    XUnmapEvent xunmap;
    XMapEvent xmap;
    XMapRequestEvent xmaprequest;
    XReparentEvent xreparent;
    XKeymapEvent xkeymap;
    XMappingEvent xmapping;
    long pad[24];
} XEvent;

#define None 0L
#define True 1
#define False 0
#define PropModeReplace 0
#define PropModePrepend 1
#define PropModeAppend 2
/* XPropertyEvent.state */
#define PropertyNewValue 0
#define PropertyDelete 1
#define RevertToNone 0
#define RevertToPointerRoot 1
#define RevertToParent 2
#define PointerRoot 1L
int XConvertSelection(Display *d, Atom selection, Atom target, Atom property, Window requestor, Time time);
int XSetSelectionOwner(Display *d, Atom selection, Window owner, Time time);
Window XGetSelectionOwner(Display *d, Atom selection);
int XGetWindowProperty(Display *d, Window w, Atom property, long offset, long length, Bool del, Atom req_type,
                       Atom *actual_type, int *actual_format, unsigned long *nitems, unsigned long *bytes_after,
                       unsigned char **prop);
int XDeleteProperty(Display *d, Window w, Atom property);
Status XSendEvent(Display *d, Window w, Bool propagate, long event_mask, union _XEvent *event);
Status XFetchName(Display *d, Window w, char **name);
int XGetInputFocus(Display *d, Window *focus, int *revert_to);
int XSetInputFocus(Display *d, Window focus, int revert_to, Time time);
int XLowerWindow(Display *d, Window w);
int XQueryKeymap(Display *d, char keys[32]);
Cursor XCreateFontCursor(Display *d, unsigned int shape);
int XFreeCursor(Display *d, Cursor c);
/* a function here, not Xutil's macro through the image's own function table (which x11.js fills with it) */
int XPutPixel(XImage *img, int x, int y, unsigned long pixel);
#define GXclear 0x0
#define GXcopy 0x3
#define Button1Mask (1<<8)
#define Button2Mask (1<<9)
#define Button3Mask (1<<10)
#define ShiftMask (1<<0)
#define ControlMask (1<<2)
#define Mod1Mask (1<<3)
#define AnyPropertyType 0L
#define GCFunction (1L<<0)
#define GCForeground (1L<<2)
#define GCBackground (1L<<3)
#define GCGraphicsExposures (1L<<16)
#define Button1 1
#define Button2 2
#define Button3 3
#define CurrentTime 0L
#define InputOutput 1
#define ZPixmap 2
#define PseudoColor 3
#define TrueColor 4
#define GrabModeAsync 1
#define KeyPress 2
#define KeyRelease 3
#define ButtonPress 4
#define ButtonRelease 5
#define MotionNotify 6
#define Expose 12
#define GraphicsExpose 13
#define NoExpose 14
#define VisibilityNotify 15
#define CreateNotify 16
#define DestroyNotify 17
#define UnmapNotify 18
#define MapNotify 19
#define MapRequest 20
#define ReparentNotify 21
#define ConfigureNotify 22
#define ClientMessage 33
#define MappingNotify 34
/* the rest of X.h's event types */
#define CirculateNotify 26
#define CirculateRequest 27
#define PropertyNotify 28
#define SelectionClear 29
#define SelectionRequest 30
#define SelectionNotify 31
#define ColormapNotify 32
#define GenericEvent 35
#define LASTEvent 36
#define ConfigureRequest 23
#define GravityNotify 24
#define ResizeRequest 25
#define EnterNotify 7
#define LeaveNotify 8
#define FocusIn 9
#define FocusOut 10
#define KeymapNotify 11
#define DoRed 1
#define DoGreen 2
#define DoBlue 4
#define CWBackPixel (1L<<1)
#define CWBorderPixel (1L<<3)
#define CWBackingStore (1L<<6)
#define CWOverrideRedirect (1L<<9)
#define CWSaveUnder (1L<<10)
/* backing_store (X.h) */
#define NotUseful 0
#define WhenMapped 1
#define Always 2
#define CWEventMask (1L<<11)
#define CWColormap (1L<<13)
#define NoEventMask 0L
#define KeyPressMask (1L<<0)
#define KeyReleaseMask (1L<<1)
#define ButtonPressMask (1L<<2)
#define ButtonReleaseMask (1L<<3)
#define PointerMotionMask (1L<<6)
#define ExposureMask (1L<<15)
#define StructureNotifyMask (1L<<17)
/* The rest of the mask, from X.h. A driver that asks for the whole desktop's worth of events --
   Quake's SUN one does -- names all of them, and a missing macro reads as an undeclared identifier
   inside a constant expression, which is a confusing way to say "this header is short". */
#define EnterWindowMask (1L<<4)
#define LeaveWindowMask (1L<<5)
#define PointerMotionHintMask (1L<<7)
#define Button1MotionMask (1L<<8)
#define Button2MotionMask (1L<<9)
#define Button3MotionMask (1L<<10)
#define Button4MotionMask (1L<<11)
#define Button5MotionMask (1L<<12)
#define ButtonMotionMask (1L<<13)
#define KeymapStateMask (1L<<14)
#define VisibilityChangeMask (1L<<16)
#define ResizeRedirectMask (1L<<18)
#define SubstructureNotifyMask (1L<<19)
#define SubstructureRedirectMask (1L<<20)
#define FocusChangeMask (1L<<21)
#define PropertyChangeMask (1L<<22)
#define ColormapChangeMask (1L<<23)
#define OwnerGrabButtonMask (1L<<24)
#define AllocNone 0
#define AllocAll 1
#define DefaultScreen(d) XDefaultScreen(d)
#define RootWindow(d,s) XRootWindow(d,s)
int XDisplayWidth(Display *d, int screen);
int XDisplayHeight(Display *d, int screen);
#define DisplayWidth(d,s) XDisplayWidth(d,s)
#define DisplayHeight(d,s) XDisplayHeight(d,s)

/*
 * The SCREEN, asked for the same numbers by the other spelling: Quake's Linux driver writes
 * DisplayWidth(dpy, screen) and its SUN driver writes WidthOfScreen(ScreenOfDisplay(dpy, screen)).
 * Both answer the one display the environment was installed with (x11.js, option screen: 640x480 unless
 * a host asks for another) -- read at run time, as Xlib's macros read the Display, because Blender
 * sizes its window to the screen and a page can offer more than 640x480.
 */
/*
 * The screen, its depths and pixmap formats, and the Display's public part (Xlib.h's _XPrivDisplay), in
 * Xlib's i386 layout: x11.js builds them at XOpenDisplay for a program that reads them as Xlib's own
 * macros do. The macros here stay calls, which answer the same.
 */
typedef struct { int depth; int nvisuals; Visual *visuals; } Depth;
typedef struct { struct _XExtData *ext_data; int depth; int bits_per_pixel; int scanline_pad; } ScreenFormat;
typedef struct _XScreen {
    struct _XExtData *ext_data;
    struct _XDisplay *display;
    Window root;
    int width, height;
    int mwidth, mheight;
    int ndepths;
    Depth *depths;
    int root_depth;
    Visual *root_visual;
    GC default_gc;
    Colormap cmap;
    unsigned long white_pixel;
    unsigned long black_pixel;
    int max_maps, min_maps;
    int backing_store;
    Bool save_unders;
    long root_input_mask;
} Screen;
typedef struct {
    struct _XExtData *ext_data;
    struct _XPrivate *private1;
    int fd;
    int private2;
    int proto_major_version;
    int proto_minor_version;
    char *vendor;
    XID private3, private4, private5;
    int private6;
    XID (*resource_alloc)(struct _XDisplay *);
    int byte_order;
    int bitmap_unit;
    int bitmap_pad;
    int bitmap_bit_order;
    int nformats;
    ScreenFormat *pixmap_format;
    int private8;
    int release;
    struct _XPrivate *private9, *private10;
    int qlen;
    unsigned long last_request_read;
    unsigned long request;
    XPointer private11, private12, private13, private14;
    unsigned max_request_size;
    struct _XrmHashBucketRec *db;
    int (*private15)(struct _XDisplay *);
    char *display_name;
    int default_screen;
    int nscreens;
    Screen *screens;
    unsigned long motion_buffer;
    unsigned long private16;
    int min_keycode;
    int max_keycode;
    XPointer private17, private18;
    int private19;
    char *xdefaults;
} *_XPrivDisplay;
Screen *ScreenOfDisplay(Display *d, int screen);
int WidthOfScreen(Screen *s);
int HeightOfScreen(Screen *s);
#define DefaultScreenOfDisplay(d) ScreenOfDisplay(d, XDefaultScreen(d))

/* XConfigureWindow's stack_mode, from X.h. */
#define Above     0
#define Below     1
#define TopIf     2
#define BottomIf  3
#define Opposite  4

Display *XOpenDisplay(const char *name);
int XCloseDisplay(Display *d);
int XDefaultScreen(Display *d);
Window XRootWindow(Display *d, int screen);
int XSync(Display *d, Bool discard);
int XFlush(Display *d);
int XSynchronize(Display *d, Bool on);
Colormap XCreateColormap(Display *d, Window w, Visual *v, int alloc);
GC XCreateGC(Display *d, Drawable dr, unsigned long mask, XGCValues *values);
int XFreeGC(Display *d, GC gc);
Pixmap XCreatePixmap(Display *d, Drawable dr, unsigned int w, unsigned int h, unsigned int depth);
int XFreePixmap(Display *d, Pixmap p);
Cursor XCreatePixmapCursor(Display *d, Pixmap src, Pixmap mask, XColor *fg, XColor *bg,
                           unsigned int x, unsigned int y);
int XDefineCursor(Display *d, Window w, Cursor c);
int XFillRectangle(Display *d, Drawable dr, GC gc, int x, int y, unsigned int w, unsigned int h);
int XGrabPointer(Display *d, Window grab, Bool owner, unsigned int mask, int pmode, int kmode,
                 Window confine, Cursor cursor, Time t);
int XUngrabPointer(Display *d, Time t);
int XWarpPointer(Display *d, Window src, Window dst, int sx, int sy,
                 unsigned int sw, unsigned int sh, int dx, int dy);
int XSelectInput(Display *d, Window w, long mask);
int XStoreName(Display *d, Window w, const char *name);
int XSetWindowColormap(Display *d, Window w, Colormap c);
int XAutoRepeatOn(Display *d);
int XAutoRepeatOff(Display *d);
int XMapWindow(Display *d, Window w);
/* Puts an event back at the head of the queue: the next XNextEvent returns it. */
int XPutBackEvent(Display *d, XEvent *ev);
/* Xlib's XDestroyImage is a macro through the image's own f.destroy_image; here it is the function that
   table points at: data (unless NULL) and image freed. */
int XDestroyImage(XImage *img);
int XResizeWindow(Display *d, Window w, unsigned int width, unsigned int height);
Bool XQueryExtension(Display *d, const char *name, int *major_opcode, int *first_event, int *first_error);
Pixmap XCreateBitmapFromData(Display *d, Drawable dr, const char *data, unsigned int width, unsigned int height);
Bool XTranslateCoordinates(Display *d, Window src, Window dst, int src_x, int src_y, int *dst_x, int *dst_y,
                           Window *child);
Status XQueryTree(Display *d, Window w, Window *root, Window *parent, Window **children, unsigned int *n);
Bool XCheckTypedEvent(Display *d, int type, XEvent *ev);
Colormap XDefaultColormap(Display *d, int screen);
int XQueryColor(Display *d, Colormap c, XColor *color);
int XQueryColors(Display *d, Colormap c, XColor *colors, int n);
/* A window's attributes, in Xlib's i386 layout (92 bytes): what XGetWindowAttributes fills. */
typedef struct {
    int x, y, width, height, border_width, depth;
    Visual *visual;
    Window root;
#if defined(__cplusplus) || defined(c_plusplus)
    int c_class;
#else
    int class;
#endif
    int bit_gravity, win_gravity, backing_store;
    unsigned long backing_planes, backing_pixel;
    Bool save_under;
    Colormap colormap;
    Bool map_installed;
    int map_state;
    long all_event_masks, your_event_mask, do_not_propagate_mask;
    Bool override_redirect;
    Screen *screen;
} XWindowAttributes;
#define IsUnmapped 0
#define IsUnviewable 1
#define IsViewable 2
Status XGetWindowAttributes(Display *d, Window w, XWindowAttributes *attrs);
Status XGetGeometry(Display *d, Drawable dr, Window *root, int *x, int *y, unsigned int *width,
                    unsigned int *height, unsigned int *border, unsigned int *depth);
Bool XQueryPointer(Display *d, Window w, Window *root, Window *child, int *root_x, int *root_y,
                   int *win_x, int *win_y, unsigned int *mask);
VisualID XVisualIDFromVisual(Visual *v);
Status XMatchVisualInfo(Display *d, int screen, int depth, int c_class, XVisualInfo *info);
XVisualInfo *XGetVisualInfo(Display *d, long mask, XVisualInfo *vinfo_template, int *nitems);
Visual *XDefaultVisual(Display *d, int screen);
int XDestroyWindow(Display *d, Window w);
int XFreeColormap(Display *d, Colormap c);
#define DefaultVisual(d, s) XDefaultVisual(d, s)
#define VisualIDMask       0x1
#define VisualScreenMask   0x4
#define VisualDepthMask    0x8
#define VisualClassMask    0x10

Window XCreateSimpleWindow(Display *d, Window parent, int x, int y, unsigned int w, unsigned int h,
                           unsigned int border_width, unsigned long border, unsigned long background);
Window XCreateWindow(Display *d, Window parent, int x, int y, unsigned int w, unsigned int h,
                     unsigned int border, int depth, unsigned int c_class, Visual *visual,
                     unsigned long mask, XSetWindowAttributes *attrs);
XImage *XCreateImage(Display *d, Visual *v, unsigned int depth, int format, int offset,
                     char *data, unsigned int w, unsigned int h, int pad, int bytes_per_line);
int XPutImage(Display *d, Drawable dr, GC gc, XImage *img, int sx, int sy, int dx, int dy,
              unsigned int w, unsigned int h);
int XStoreColors(Display *d, Colormap c, XColor *colors, int n);
int XPending(Display *d);
int XNextEvent(Display *d, XEvent *ev);
/* Quake III's linux_glimp.c: peeking (it tells key repeat from a real release by the next event),
   error handlers, pointer acceleration, size hints, and the thread switch. */
int XPeekEvent(Display *d, XEvent *ev);
/* Display accessors Xlib defines as macros over the opaque Display; here, functions behind them. */
int XConnectionNumber(Display *d);
unsigned long XBlackPixel(Display *d, int screen);
unsigned long XWhitePixel(Display *d, int screen);
#define ConnectionNumber(d) XConnectionNumber(d)
#define BlackPixel(d, s) XBlackPixel(d, s)
#define WhitePixel(d, s) XWhitePixel(d, s)
int XEventsQueued(Display *d, int mode);
#define QueuedAlready 0
#define QueuedAfterReading 1
#define QueuedAfterFlush 2
typedef struct {
    int type;
    Display *display;
    unsigned long resourceid;    /* an XID */
    unsigned long serial;
    unsigned char error_code, request_code, minor_code;
} XErrorEvent;
typedef int (*XErrorHandler)(Display *, XErrorEvent *);
XErrorHandler XSetErrorHandler(XErrorHandler handler);
int XGetErrorText(Display *d, int code, char *buf, int length);
int XGetPointerControl(Display *d, int *accel_numerator, int *accel_denominator, int *threshold);
int XChangePointerControl(Display *d, Bool do_accel, Bool do_threshold, int accel_numerator, int accel_denominator, int threshold);
Status XInitThreads(void);
KeySym XKeycodeToKeysym(Display *d, unsigned int keycode, int index);
KeySym XLookupKeysym(XKeyEvent *ev, int index);
int XGrabKeyboard(Display *d, Window w, Bool owner, int pmode, int kmode, Time t);
int XUngrabKeyboard(Display *d, Time t);
int XMoveWindow(Display *d, Window w, int x, int y);
int XRaiseWindow(Display *d, Window w);
int XLookupString(XKeyEvent *ev, char *buf, int n, KeySym *ks, void *status);

/*
 * THE WINDOW TREE, the queue's searches and the keymap (src/env/x11-windows.js, x11-keymap.js):
 * what an Xt-style client -- windows inside windows, each with its own event mask -- calls.
 */
#ifndef _PRISM_KEYCODE_DEFINED
#define _PRISM_KEYCODE_DEFINED
typedef unsigned char KeyCode;
#endif
typedef struct { int max_keypermod; KeyCode *modifiermap; } XModifierKeymap;
#define CopyFromParent 0L
#define InputOnly 2
#define LockMask (1<<1)
#define Mod1Mask (1<<3)
#define Mod2Mask (1<<4)
#define Mod3Mask (1<<5)
#define Mod4Mask (1<<6)
#define Mod5Mask (1<<7)
#define Button4Mask (1<<11)
#define Button5Mask (1<<12)
#define AnyModifier (1<<15)
#define CWBackPixmap (1L<<0)
#define CWBorderPixmap (1L<<2)
#define CWBitGravity (1L<<4)
#define CWWinGravity (1L<<5)
#define CWBackingPlanes (1L<<7)
#define CWBackingPixel (1L<<8)
#define CWDontPropagate (1L<<12)
#define CWCursor (1L<<14)
#define CWBorderWidth (1<<4)
#define CWSibling (1<<5)
#define CWStackMode (1<<6)
#define NotifyNormal 0
#define NotifyGrab 1
#define NotifyUngrab 2
#define NotifyWhileGrabbed 3
#define NotifyAncestor 0
#define NotifyVirtual 1
#define NotifyInferior 2
#define NotifyNonlinear 3
#define NotifyNonlinearVirtual 4
#define NotifyPointer 5
#define NotifyPointerRoot 6
#define NotifyDetailNone 7
#define PointerWindow 0L
#define InputFocus 1L
#define QLength(d) XQLength(d)
int XQLength(Display *d);
int XMapSubwindows(Display *d, Window w);
int XUnmapWindow(Display *d, Window w);
int XUnmapSubwindows(Display *d, Window w);
int XMapRaised(Display *d, Window w);
int XDestroySubwindows(Display *d, Window w);
int XReparentWindow(Display *d, Window w, Window parent, int x, int y);
int XMoveResizeWindow(Display *d, Window w, int x, int y, unsigned int width, unsigned int height);
int XSetWindowBorderWidth(Display *d, Window w, unsigned int width);
int XChangeWindowAttributes(Display *d, Window w, unsigned long mask, XSetWindowAttributes *attrs);
int XWindowEvent(Display *d, Window w, long mask, XEvent *ev);
int XMaskEvent(Display *d, long mask, XEvent *ev);
Bool XCheckWindowEvent(Display *d, Window w, long mask, XEvent *ev);
Bool XCheckMaskEvent(Display *d, long mask, XEvent *ev);
Bool XCheckTypedWindowEvent(Display *d, Window w, int type, XEvent *ev);
int XIfEvent(Display *d, XEvent *ev, Bool (*predicate)(Display *, XEvent *, XPointer), XPointer arg);
Bool XCheckIfEvent(Display *d, XEvent *ev, Bool (*predicate)(Display *, XEvent *, XPointer), XPointer arg);
int XPeekIfEvent(Display *d, XEvent *ev, Bool (*predicate)(Display *, XEvent *, XPointer), XPointer arg);
int XDisplayKeycodes(Display *d, int *min_keycodes, int *max_keycodes);
KeySym *XGetKeyboardMapping(Display *d, KeyCode first, int count, int *keysyms_per_keycode);
XModifierKeymap *XGetModifierMapping(Display *d);
int XFreeModifiermap(XModifierKeymap *map);
int XGetPointerMapping(Display *d, unsigned char *map, int n);
int XRefreshKeyboardMapping(XMappingEvent *ev);
char *XKeysymToString(KeySym ks);
KeySym XStringToKeysym(const char *s);
KeyCode XKeysymToKeycode(Display *d, KeySym ks);
#define AsyncPointer 0
#define SyncPointer 1
#define ReplayPointer 2
#define AsyncKeyboard 3
#define SyncKeyboard 4
#define ReplayKeyboard 5
#define AsyncBoth 6
#define SyncBoth 7
int XAllowEvents(Display *d, int mode, Time t);

/*
 * ICCCM: the properties a client sets so that a WINDOW MANAGER knows what to do with it -- a name,
 * an icon name, a size hint, the WM_DELETE_WINDOW protocol. Quake's SUN driver sets all of them
 * where its X11 driver sets none, which is the difference between a program written for a
 * workstation desktop and one written for a Linux box in 1996.
 *
 * There is no window manager here; the PAGE is one, as it already is for Win32. So these carry the
 * window's NAME to the same place XStoreName does and are otherwise no-ops -- see src/env/x11.js.
 */
typedef struct {
    unsigned char *value;
    Atom encoding;
    int format;
    unsigned long nitems;
} XTextProperty;
Status XStringListToTextProperty(char **list, int count, XTextProperty *prop);

typedef struct {
    long flags;
    int input;
    int initial_state;
    Pixmap icon_pixmap;
    Window icon_window;
    int icon_x, icon_y;
    Pixmap icon_mask;
    unsigned long window_group;   /* an XID; the header names no such type here */
} XWMHints;

typedef struct {
    char *res_name;
    char *res_class;
} XClassHint;

typedef struct {
    long flags;
    int x, y;
    int width, height;
    int min_width, min_height;
    int max_width, max_height;
    int width_inc, height_inc;
    struct { int x; int y; } min_aspect, max_aspect;
    int base_width, base_height;
    int win_gravity;
} XSizeHints;
/* XSizeHints.flags, X.org's values. */
#define USPosition (1L << 0)
#define USSize (1L << 1)
#define PPosition (1L << 2)
#define PSize (1L << 3)
#define PMinSize (1L << 4)
#define PMaxSize (1L << 5)
#define PResizeInc (1L << 6)
#define PAspect (1L << 7)
#define PBaseSize (1L << 8)
#define PWinGravity (1L << 9)

typedef struct {
    int x, y;
    int width, height;
    int border_width;
    Window sibling;
    int stack_mode;
} XWindowChanges;

#define InputHint       (1L << 0)
#define StateHint       (1L << 1)
#define IconPixmapHint  (1L << 2)
#define IconWindowHint  (1L << 3)
#define IconPositionHint (1L << 4)
#define IconMaskHint    (1L << 5)
#define WindowGroupHint (1L << 6)
#define AllHints (InputHint|StateHint|IconPixmapHint|IconWindowHint|IconPositionHint|IconMaskHint|WindowGroupHint)
#define XUrgencyHint    (1L << 8)
#define WithdrawnState  0
#define NormalState     1
#define IconicState     3
#define PropModeReplace 0
/* XGrabPointer's and XGrabKeyboard's answers (X.h). */
#define GrabSuccess 0
#define AlreadyGrabbed 1
#define GrabInvalidTime 2
#define GrabNotViewable 3
#define GrabFrozen 4
#define CWX             (1<<0)
#define CWY             (1<<1)
#define CWWidth         (1<<2)
#define CWHeight        (1<<3)

Atom XInternAtom(Display *d, const char *name, Bool only_if_exists);
int XChangeProperty(Display *d, Window w, Atom prop, Atom type, int format, int mode,
                    const unsigned char *data, int nelements);
XWMHints *XAllocWMHints(void);
XSizeHints *XAllocSizeHints(void);
void XSetWMNormalHints(Display *d, Window w, XSizeHints *hints);
XClassHint *XAllocClassHint(void);
int XSetClassHint(Display *d, Window w, XClassHint *hint);
int XSetWMHints(Display *d, Window w, XWMHints *hints);
void XSetWMProperties(Display *d, Window w, XTextProperty *name, XTextProperty *icon,
                      char **argv, int argc, XSizeHints *normal, XWMHints *wm, XClassHint *cls);
Status XSetWMProtocols(Display *d, Window w, Atom *protocols, int count);
int XConfigureWindow(Display *d, Window w, unsigned int mask, XWindowChanges *changes);
int XUndefineCursor(Display *d, Window w);
int XFree(void *data);
char *XFetchBytes(Display *d, int *nbytes_return);
/* Core fonts, in Xlib's layout (src/env/x11-draw.js). With no font path and no VGA font the server has
   none: XLoadQueryFont answers NULL for every pattern, as a server with an empty font path does (ET's
   linux_glimp.c then skips its debug font). */
typedef unsigned long Font;
typedef struct { short lbearing, rbearing, width, ascent, descent; unsigned short attributes; } XCharStruct;
typedef struct { Atom name; unsigned long card32; } XFontProp;
typedef struct {
  void *ext_data; Font fid; unsigned direction;
  unsigned min_char_or_byte2, max_char_or_byte2, min_byte1, max_byte1;
  Bool all_chars_exist; unsigned default_char; int n_properties; XFontProp *properties;
  XCharStruct min_bounds, max_bounds; XCharStruct *per_char; int ascent, descent;
} XFontStruct;
XFontStruct *XLoadQueryFont(Display *d, const char *name);
int XUnloadFont(Display *d, Font font);
int XFreeFont(Display *d, XFontStruct *f);

/*
 * CORE DRAWING: the requests a textbook X client makes of the server -- Rosetta Code's Xlib
 * solutions, the Xlib manual's examples. Rasterised by src/env/x11-draw.js on a TrueColor surface;
 * the core fonts are a host's font path (real PCF fonts by XLFD name) or else the VGA ROM's 8x16
 * (ascent 12, descent 4), whatever name is asked for.
 */
typedef struct { short x, y; } XPoint;
typedef struct { short x1, y1, x2, y2; } XSegment;
typedef struct { short x, y; unsigned short width, height; } XRectangle;
typedef struct { short x, y; unsigned short width, height; short angle1, angle2; } XArc;
#define GXand 0x1
#define GXxor 0x6
#define GXor 0x7
#define GXset 0xf
#define GCLineWidth (1L<<4)
#define GCFont (1L<<14)
#define CoordModeOrigin 0
#define CoordModePrevious 1
#define Complex 0
#define Nonconvex 1
#define Convex 2
#define LineSolid 0
#define LineOnOffDash 1
#define LineDoubleDash 2
#define CapNotLast 0
#define CapButt 1
#define CapRound 2
#define CapProjecting 3
#define JoinMiter 0
#define JoinRound 1
#define JoinBevel 2
#define DefaultGC(d, s) XDefaultGC(d, s)
#define DefaultRootWindow(d) XRootWindow(d, 0)
#define DefaultDepth(d, s) 24
#define DefaultColormap(d, s) XCreateColormap(d, XRootWindow(d, s), XDefaultVisual(d, s), AllocNone)
GC XDefaultGC(Display *d, int screen);
int XChangeGC(Display *d, GC gc, unsigned long mask, XGCValues *values);
int XSetForeground(Display *d, GC gc, unsigned long pixel);
int XSetBackground(Display *d, GC gc, unsigned long pixel);
int XSetFunction(Display *d, GC gc, int function);
int XSetLineAttributes(Display *d, GC gc, unsigned int width, int line_style, int cap_style, int join_style);
int XSetFont(Display *d, GC gc, Font font);
int XDrawPoint(Display *d, Drawable dr, GC gc, int x, int y);
int XDrawPoints(Display *d, Drawable dr, GC gc, XPoint *points, int n, int mode);
int XDrawLine(Display *d, Drawable dr, GC gc, int x1, int y1, int x2, int y2);
int XDrawLines(Display *d, Drawable dr, GC gc, XPoint *points, int n, int mode);
int XDrawSegments(Display *d, Drawable dr, GC gc, XSegment *segments, int n);
int XDrawRectangle(Display *d, Drawable dr, GC gc, int x, int y, unsigned int w, unsigned int h);
int XDrawRectangles(Display *d, Drawable dr, GC gc, XRectangle *rects, int n);
int XFillRectangles(Display *d, Drawable dr, GC gc, XRectangle *rects, int n);
int XFillPolygon(Display *d, Drawable dr, GC gc, XPoint *points, int n, int shape, int mode);
int XDrawArc(Display *d, Drawable dr, GC gc, int x, int y, unsigned int w, unsigned int h, int a1, int a2);
int XFillArc(Display *d, Drawable dr, GC gc, int x, int y, unsigned int w, unsigned int h, int a1, int a2);
int XDrawString(Display *d, Drawable dr, GC gc, int x, int y, const char *s, int n);
int XDrawImageString(Display *d, Drawable dr, GC gc, int x, int y, const char *s, int n);
int XClearWindow(Display *d, Window w);
int XClearArea(Display *d, Window w, int x, int y, unsigned int width, unsigned int height, Bool exposures);
int XSetWindowBackground(Display *d, Window w, unsigned long pixel);
int XCopyArea(Display *d, Drawable src, Drawable dst, GC gc, int sx, int sy, unsigned int w, unsigned int h, int dx, int dy);
Status XAllocColor(Display *d, Colormap c, XColor *color);
Status XParseColor(Display *d, Colormap c, const char *spec, XColor *color);
Status XLookupColor(Display *d, Colormap c, const char *spec, XColor *exact, XColor *screen);
Status XAllocNamedColor(Display *d, Colormap c, const char *spec, XColor *screen, XColor *exact);
XFontStruct *XQueryFont(Display *d, unsigned long font_id);
Font XLoadFont(Display *d, const char *name);
int XTextWidth(XFontStruct *f, const char *s, int n);
/* GC state the drawing honours (x11-draw.js): plane mask, fill styles, clip, dashes, fonts. */
#define AllPlanes ((unsigned long)~0L)
#define GXandReverse 0x2
#define GXandInverted 0x4
#define GXnoop 0x5
#define GXnor 0x8
#define GXequiv 0x9
#define GXinvert 0xa
#define GXorReverse 0xb
#define GXcopyInverted 0xc
#define GXorInverted 0xd
#define GXnand 0xe
#define GCPlaneMask (1L<<1)
#define GCLineStyle (1L<<5)
#define GCCapStyle (1L<<6)
#define GCJoinStyle (1L<<7)
#define GCFillStyle (1L<<8)
#define GCFillRule (1L<<9)
#define GCTile (1L<<10)
#define GCStipple (1L<<11)
#define GCTileStipXOrigin (1L<<12)
#define GCTileStipYOrigin (1L<<13)
#define GCSubwindowMode (1L<<15)
#define GCClipXOrigin (1L<<17)
#define GCClipYOrigin (1L<<18)
#define GCClipMask (1L<<19)
#define GCDashOffset (1L<<20)
#define GCDashList (1L<<21)
#define GCArcMode (1L<<22)
#define FillSolid 0
#define FillTiled 1
#define FillStippled 2
#define FillOpaqueStippled 3
#define EvenOddRule 0
#define WindingRule 1
#define ArcChord 0
#define ArcPieSlice 1
#define ClipByChildren 0
#define IncludeInferiors 1
#define Unsorted 0
#define YSorted 1
#define YXSorted 2
#define YXBanded 3
typedef struct { char *chars; int nchars; int delta; Font font; } XTextItem;
typedef struct { unsigned char byte1, byte2; } XChar2b;
XImage *XGetImage(Display *d, Drawable dr, int x, int y, unsigned int w, unsigned int h, unsigned long plane_mask,
                  int format);
int XSetPlaneMask(Display *d, GC gc, unsigned long plane_mask);
int XSetState(Display *d, GC gc, unsigned long fg, unsigned long bg, int function, unsigned long plane_mask);
int XSetDashes(Display *d, GC gc, int dash_offset, const char *dash_list, int n);
int XSetFillStyle(Display *d, GC gc, int fill_style);
int XSetFillRule(Display *d, GC gc, int fill_rule);
int XSetArcMode(Display *d, GC gc, int arc_mode);
int XSetTile(Display *d, GC gc, Pixmap tile);
int XSetStipple(Display *d, GC gc, Pixmap stipple);
int XSetTSOrigin(Display *d, GC gc, int x, int y);
int XSetClipOrigin(Display *d, GC gc, int x, int y);
int XSetClipMask(Display *d, GC gc, Pixmap mask);
int XSetClipRectangles(Display *d, GC gc, int x, int y, XRectangle *rects, int n, int ordering);
int XSetGraphicsExposures(Display *d, GC gc, Bool on);
int XSetSubwindowMode(Display *d, GC gc, int mode);
Status XGetGCValues(Display *d, GC gc, unsigned long mask, XGCValues *values);
int XCopyGC(Display *d, GC src, unsigned long mask, GC dst);
Pixmap XCreatePixmapFromBitmapData(Display *d, Drawable dr, char *data, unsigned int w, unsigned int h,
                                   unsigned long fg, unsigned long bg, unsigned int depth);
int XCopyPlane(Display *d, Drawable src, Drawable dst, GC gc, int sx, int sy, unsigned int w, unsigned int h,
               int dx, int dy, unsigned long plane);
int XDrawArcs(Display *d, Drawable dr, GC gc, XArc *arcs, int n);
int XFillArcs(Display *d, Drawable dr, GC gc, XArc *arcs, int n);
int XDrawText(Display *d, Drawable dr, GC gc, int x, int y, XTextItem *items, int n);
int XDrawString16(Display *d, Drawable dr, GC gc, int x, int y, const XChar2b *s, int n);
int XDrawImageString16(Display *d, Drawable dr, GC gc, int x, int y, const XChar2b *s, int n);
int XTextWidth16(XFontStruct *f, const XChar2b *s, int n);
int XTextExtents(XFontStruct *f, const char *s, int n, int *direction, int *ascent, int *descent, XCharStruct *overall);
int XTextExtents16(XFontStruct *f, const XChar2b *s, int n, int *direction, int *ascent, int *descent, XCharStruct *overall);
int XQueryTextExtents(Display *d, unsigned long font_id, const char *s, int n, int *direction, int *ascent, int *descent,
                      XCharStruct *overall);
Bool XGetFontProperty(XFontStruct *f, Atom atom, unsigned long *value);
char **XListFonts(Display *d, const char *pattern, int maxnames, int *count);
int XFreeFontNames(char **list);
#endif
`;

const XUTIL = `
#ifndef _PRISM_XUTIL_H
#define _PRISM_XUTIL_H
#include <X11/Xlib.h>
#endif
`;

/*
 * The PREDEFINED ATOMS. X interns most atom names at run time, but the first sixty-eight are fixed
 * by the protocol and a client may use them without asking -- XA_STRING is what an ICCCM text
 * property says its encoding is. This header was stubbed empty, which turned Quake's
 * VID_SetWindowTitle into a function that could not be emitted.
 */
const XATOM = `
#ifndef _PRISM_XATOM_H
#define _PRISM_XATOM_H
#include <X11/Xlib.h>
#define XA_PRIMARY        ((Atom) 1)
#define XA_SECONDARY      ((Atom) 2)
#define XA_ARC            ((Atom) 3)
#define XA_ATOM           ((Atom) 4)
#define XA_BITMAP         ((Atom) 5)
#define XA_CARDINAL       ((Atom) 6)
#define XA_COLORMAP       ((Atom) 7)
#define XA_CURSOR         ((Atom) 8)
#define XA_DRAWABLE       ((Atom) 17)
#define XA_FONT           ((Atom) 18)
#define XA_INTEGER        ((Atom) 19)
#define XA_PIXMAP         ((Atom) 20)
#define XA_POINT          ((Atom) 21)
#define XA_RECTANGLE      ((Atom) 22)
#define XA_STRING         ((Atom) 31)
#define XA_VISUALID       ((Atom) 32)
#define XA_WINDOW         ((Atom) 33)
#define XA_WM_COMMAND     ((Atom) 34)
#define XA_WM_HINTS       ((Atom) 35)
#define XA_WM_CLIENT_MACHINE ((Atom) 36)
#define XA_WM_ICON_NAME   ((Atom) 37)
#define XA_WM_ICON_SIZE   ((Atom) 38)
#define XA_WM_NAME        ((Atom) 39)
#define XA_WM_NORMAL_HINTS ((Atom) 40)
#define XA_WM_SIZE_HINTS  ((Atom) 41)
#define XA_WM_ZOOM_HINTS  ((Atom) 42)
#define XA_WM_CLASS       ((Atom) 67)
#define XA_WM_TRANSIENT_FOR ((Atom) 68)
#endif
`;

/*
 * The X Input extension (libXi) -- tablets and other extra devices -- declared so a program compiles
 * and REFUSED at run time, as MIT-SHM is: XGetExtensionVersion answers NoSuchExtension and a program
 * goes on with the core pointer. Blender's GHOST reads a tablet's pressure through it. The layouts
 * are libXi's, so code that walks a device list it was never given still compiles to the right
 * offsets.
 */
const XINPUT = `#ifndef _PRISM_XINPUT_H
#define _PRISM_XINPUT_H
#include <X11/Xlib.h>
#define INAME "XInputExtension"
#define NoSuchExtension 1
#define KeyClass 0
#define ButtonClass 1
#define ValuatorClass 2
#define FeedbackClass 3
#define ProximityClass 4
#define FocusClass 5
#define OtherClass 6
#define _deviceKeyPress 0
#define _deviceKeyRelease 1
#define _deviceButtonPress 0
#define _deviceButtonRelease 1
#define _deviceMotionNotify 0
#define _proximityIn 0
#define _proximityOut 1
typedef unsigned long XEventClass;
typedef struct { int present; short major_version; short minor_version; } XExtensionVersion;
typedef struct _XAnyClassinfo { XID c_class; int length; } XAnyClassInfo, *XAnyClassPtr;
typedef struct _XAxisInfo { int resolution; int min_value; int max_value; } XAxisInfo, *XAxisInfoPtr;
typedef struct _XValuatorInfo { XID c_class; int length; unsigned char num_axes; unsigned char mode;
    unsigned long motion_buffer; XAxisInfoPtr axes; } XValuatorInfo, *XValuatorInfoPtr;
typedef struct _XDeviceInfo { XID id; Atom type; char *name; int num_classes; int use;
    XAnyClassPtr inputclassinfo; } XDeviceInfo, *XDeviceInfoPtr;
typedef struct { unsigned char input_class; unsigned char event_type_base; } XInputClassInfo;
typedef struct { XID device_id; int num_classes; XInputClassInfo *classes; } XDevice;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display; Window window;
    XID deviceid; Window root; Window subwindow; Time time; int x, y; int x_root; int y_root;
    unsigned int state; char is_hint; Bool same_screen; unsigned int device_state;
    unsigned char axes_count; unsigned char first_axis; int axis_data[6]; } XDeviceMotionEvent;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display; Window window;
    XID deviceid; Window root; Window subwindow; Time time; int x, y; int x_root; int y_root;
    unsigned int state; Bool same_screen; unsigned int device_state;
    unsigned char axes_count; unsigned char first_axis; int axis_data[6]; } XProximityNotifyEvent;
#define FindTypeAndClass(d,type,_class,classid,offset) \\
    { int _i; XInputClassInfo *_ip; type = 0; _class = 0; \\
      for (_i=0, _ip= ((XDevice *) d)->classes; _i< ((XDevice *) d)->num_classes; _i++, _ip++) \\
        if (_ip->input_class == classid) { type = _ip->event_type_base + offset; \\
          _class = ((XDevice *) d)->device_id << 8 | type; } }
#define DeviceMotionNotify(d,type,_class) FindTypeAndClass(d, type, _class, ValuatorClass, _deviceMotionNotify)
#define ProximityIn(d,type,_class) FindTypeAndClass(d, type, _class, ProximityClass, _proximityIn)
#define ProximityOut(d,type,_class) FindTypeAndClass(d, type, _class, ProximityClass, _proximityOut)
XExtensionVersion *XGetExtensionVersion(Display *d, const char *name);
XDeviceInfo *XListInputDevices(Display *d, int *ndevices);
void XFreeDeviceList(XDeviceInfo *list);
XDevice *XOpenDevice(Display *d, XID id);
int XCloseDevice(Display *d, XDevice *dev);
int XSelectExtensionEvent(Display *d, Window w, XEventClass *classes, int count);
typedef struct { unsigned char c_class; unsigned char length; } XInputClass;
typedef struct { XID device_id; int num_classes; XInputClass *data; } XDeviceState;
int XGetSelectedExtensionEvents(Display *d, Window w, int *this_client_count, XEventClass **this_client_list,
    int *all_clients_count, XEventClass **all_clients_list);
XDeviceState *XQueryDeviceState(Display *d, XDevice *dev);
void XFreeDeviceState(XDeviceState *list);
#endif
`;

const XF86VMODE_H = `#ifndef _PRISM_XF86VMODE_H
#define _PRISM_XF86VMODE_H
#include <X11/Xlib.h>
typedef struct {
    unsigned int dotclock;
    unsigned short hdisplay, hsyncstart, hsyncend, htotal, hskew;
    unsigned short vdisplay, vsyncstart, vsyncend, vtotal;
    unsigned int flags;
    int privsize;
#if defined(__cplusplus)
    int *c_private;  /* as xf86vmode.h spells it for C++ */
#else
    int *private;
#endif
} XF86VidModeModeInfo;
Bool XF86VidModeQueryVersion(Display *dpy, int *major, int *minor);
Bool XF86VidModeGetAllModeLines(Display *dpy, int screen, int *count, XF86VidModeModeInfo ***modes);
Bool XF86VidModeSwitchToMode(Display *dpy, int screen, XF86VidModeModeInfo *mode);
Bool XF86VidModeSetViewPort(Display *dpy, int screen, int x, int y);
/* Gamma: the ramp is kept (src/env/x11.js); the 1.0 gamma triple is not implemented. */
typedef struct { float red, green, blue; } XF86VidModeGamma;
Bool XF86VidModeGetGamma(Display *dpy, int screen, XF86VidModeGamma *gamma);
Bool XF86VidModeSetGamma(Display *dpy, int screen, XF86VidModeGamma *gamma);
Bool XF86VidModeGetGammaRampSize(Display *dpy, int screen, int *size);
Bool XF86VidModeGetGammaRamp(Display *dpy, int screen, int size, unsigned short *red, unsigned short *green, unsigned short *blue);
Bool XF86VidModeSetGammaRamp(Display *dpy, int screen, int size, unsigned short *red, unsigned short *green, unsigned short *blue);
#endif
`;

const XSHM = `
#ifndef _PRISM_XSHM_H
#define _PRISM_XSHM_H
#include <X11/Xlib.h>
/*
 * MIT-SHM as XShm.h declares it. PRISM's own programs are told no at run time (XShmQueryExtension),
 * a supported answer that sends them down their ordinary XImage path; a host that runs binaries
 * linked against the real Xlib can offer it (src/env/x11.js, option shm).
 */
#define X_ShmQueryVersion 0
#define X_ShmAttach 1
#define X_ShmDetach 2
#define X_ShmPutImage 3
#define ShmCompletion 0
#define ShmNumberEvents 1
#define BadShmSeg 0
typedef unsigned long ShmSeg;
typedef struct { int type; unsigned long serial; Bool send_event; Display *display; Drawable drawable;
                 int major_code; int minor_code; ShmSeg shmseg; unsigned long offset; } XShmCompletionEvent;
typedef struct { ShmSeg shmseg; int shmid; char *shmaddr; Bool readOnly; } XShmSegmentInfo;
Bool XShmQueryExtension(Display *d);
Bool XShmQueryVersion(Display *d, int *major, int *minor, Bool *sharedPixmaps);
int XShmPixmapFormat(Display *d);
int XShmGetEventBase(Display *d);
XImage *XShmCreateImage(Display *d, Visual *v, unsigned int depth, int format, char *data,
                        XShmSegmentInfo *info, unsigned int w, unsigned int h);
Bool XShmAttach(Display *d, XShmSegmentInfo *info);
Bool XShmDetach(Display *d, XShmSegmentInfo *info);
Bool XShmPutImage(Display *d, Drawable dr, GC gc, XImage *img, int sx, int sy, int dx, int dy,
                  unsigned int w, unsigned int h, Bool send_event);
#endif
`;

const KEYSYMDEF = `
#ifndef _PRISM_KEYSYM_H
#define _PRISM_KEYSYM_H
#define XK_BackSpace 0xff08
#define XK_Tab 0xff09
#define XK_Return 0xff0d
#define XK_Pause 0xff13
#define XK_Escape 0xff1b
#define XK_Delete 0xffff
#define XK_Left 0xff51
#define XK_Up 0xff52
#define XK_Right 0xff53
#define XK_Down 0xff54
#define XK_F1 0xffbe
#define XK_F2 0xffbf
#define XK_F3 0xffc0
#define XK_F4 0xffc1
#define XK_F5 0xffc2
#define XK_F6 0xffc3
#define XK_F7 0xffc4
#define XK_F8 0xffc5
#define XK_F9 0xffc6
#define XK_F10 0xffc7
#define XK_F11 0xffc8
#define XK_F12 0xffc9
/*
 * F13 to F35, which look like an excess until you see a SUN KEYBOARD: it had no separate
 * navigation cluster, so its Home, Page Up and the rest arrive as these. Quake's Sun driver reads
 * "case XK_F27: key = K_HOME" and "XK_F29: K_PGUP" -- the keys are on the keypad, and the keysyms
 * are what the server sends for them. Values from X11's own keysymdef.h, which numbers them
 * consecutively from F1.
 */
#define XK_F13 0xffca
#define XK_F14 0xffcb
#define XK_F15 0xffcc
#define XK_F16 0xffcd
#define XK_F17 0xffce
#define XK_F18 0xffcf
#define XK_F19 0xffd0
#define XK_F20 0xffd1
#define XK_F21 0xffd2
#define XK_F22 0xffd3
#define XK_F23 0xffd4
#define XK_F24 0xffd5
#define XK_F25 0xffd6
#define XK_F26 0xffd7
#define XK_F27 0xffd8
#define XK_F28 0xffd9
#define XK_F29 0xffda
#define XK_F30 0xffdb
#define XK_F31 0xffdc
#define XK_F32 0xffdd
#define XK_F33 0xffde
#define XK_F34 0xffdf
#define XK_F35 0xffe0
#define XK_Shift_L 0xffe1
#define XK_Shift_R 0xffe2
#define XK_Control_L 0xffe3
#define XK_Control_R 0xffe4
#define XK_Alt_L 0xffe9
#define XK_Alt_R 0xffea
#define XK_Meta_L 0xffe7
#define XK_Meta_R 0xffe8
#define XK_space 0x0020
#define XK_minus 0x002d
#define XK_equal 0x003d
#define XK_asciitilde 0x007e
#define XK_grave 0x0060
#define XK_Caps_Lock 0xffe5
#define XK_Num_Lock 0xff7f
#define XK_KP_Subtract 0xffad
/*
 * The navigation and keypad block, from keysymdef.h. Doom read the keyboard through a dozen keysyms;
 * Quake II's rw_x11.c binds the whole cluster, keypad included, because it lets you bind them.
 */
#define XK_Home 0xff50
#define XK_Page_Up 0xff55
#define XK_Page_Down 0xff56
#define XK_End 0xff57
#define XK_Execute 0xff62
#define XK_Insert 0xff63
#define XK_KP_Enter 0xff8d
#define XK_KP_Home 0xff95
#define XK_KP_Left 0xff96
#define XK_KP_Up 0xff97
#define XK_KP_Right 0xff98
#define XK_KP_Down 0xff99
#define XK_KP_Page_Up 0xff9a
#define XK_KP_Page_Down 0xff9b
#define XK_KP_End 0xff9c
#define XK_KP_Begin 0xff9d
#define XK_KP_Insert 0xff9e
#define XK_KP_Delete 0xff9f
#define XK_KP_Multiply 0xffaa
#define XK_KP_Add 0xffab
#define XK_KP_Divide 0xffaf
#define XK_KP_Equal 0xffbd
/* Quake III's keypad and shifted digits; values printed from X.org's keysym.h in the oracle. */
#define XK_KP_0 0xffb0
#define XK_KP_1 0xffb1
#define XK_KP_2 0xffb2
#define XK_KP_3 0xffb3
#define XK_KP_4 0xffb4
#define XK_KP_6 0xffb6
#define XK_KP_7 0xffb7
#define XK_KP_8 0xffb8
#define XK_KP_9 0xffb9
#define XK_KP_Decimal 0xffae
#define XK_KP_Space 0xff80
#define XK_ampersand 0x0026
#define XK_asciicircum 0x005e
#define XK_asterisk 0x002a
#define XK_at 0x0040
#define XK_dollar 0x0024
#define XK_exclam 0x0021
#define XK_numbersign 0x0023
#define XK_parenleft 0x0028
#define XK_parenright 0x0029
#define XK_percent 0x0025
#define XK_twosuperior 0x00b2
#endif
/* the printable range, which X numbers as ASCII */
#define XK_quotedbl 0x0022
#define XK_apostrophe 0x0027
#define XK_plus 0x002b
#define XK_comma 0x002c
#define XK_period 0x002e
#define XK_slash 0x002f
#define XK_0 0x0030
#define XK_1 0x0031
#define XK_2 0x0032
#define XK_3 0x0033
#define XK_4 0x0034
#define XK_5 0x0035
#define XK_6 0x0036
#define XK_7 0x0037
#define XK_8 0x0038
#define XK_9 0x0039
#define XK_colon 0x003a
#define XK_semicolon 0x003b
#define XK_less 0x003c
#define XK_greater 0x003e
#define XK_question 0x003f
#define XK_A 0x0041
#define XK_B 0x0042
#define XK_C 0x0043
#define XK_D 0x0044
#define XK_E 0x0045
#define XK_F 0x0046
#define XK_G 0x0047
#define XK_H 0x0048
#define XK_I 0x0049
#define XK_J 0x004a
#define XK_K 0x004b
#define XK_L 0x004c
#define XK_M 0x004d
#define XK_N 0x004e
#define XK_O 0x004f
#define XK_P 0x0050
#define XK_Q 0x0051
#define XK_R 0x0052
#define XK_S 0x0053
#define XK_T 0x0054
#define XK_U 0x0055
#define XK_V 0x0056
#define XK_W 0x0057
#define XK_X 0x0058
#define XK_Y 0x0059
#define XK_Z 0x005a
#define XK_bracketleft 0x005b
#define XK_backslash 0x005c
#define XK_bracketright 0x005d
#define XK_underscore 0x005f
#define XK_a 0x0061
#define XK_b 0x0062
#define XK_c 0x0063
#define XK_d 0x0064
#define XK_e 0x0065
#define XK_f 0x0066
#define XK_g 0x0067
#define XK_h 0x0068
#define XK_i 0x0069
#define XK_j 0x006a
#define XK_k 0x006b
#define XK_l 0x006c
#define XK_m 0x006d
#define XK_n 0x006e
#define XK_o 0x006f
#define XK_p 0x0070
#define XK_q 0x0071
#define XK_r 0x0072
#define XK_s 0x0073
#define XK_t 0x0074
#define XK_u 0x0075
#define XK_v 0x0076
#define XK_w 0x0077
#define XK_x 0x0078
#define XK_y 0x0079
#define XK_z 0x007a
#define XK_braceleft 0x007b
#define XK_bar 0x007c
#define XK_braceright 0x007d
#define XK_quoteright 0x0027
#define XK_quoteleft 0x0060
#define XK_Linefeed 0xff0a
#define XK_Scroll_Lock 0xff14
#define XK_KP_5 0xffb5
`;

/*
 * A C++ name for a C header: the header, and its names in namespace std as C++98 places them
 * ([lib.c.*], the tables of 18.1, 20.4.6, 21.4, 26.5, 27.8.2): `std::ptrdiff_t`, `std::printf`. They stay
 * global too, as glibc's headers leave them. STLport is what needed them -- its <cstddef> says
 * `using std::ptrdiff_t;` of the compiler's own, as g++ 3's libstdc++ provides it. A name that is a
 * macro in the C header (getc, putc, the <ctype.h> tests where it defines them so) is left out: a
 * using-declaration of a macro is not one.
 */
const CXX_C = (h, names = []) => `#include <${h}>\n#ifdef __cplusplus\nnamespace std {\n${names.map((n) => `#ifndef ${n}\nusing ::${n};\n#endif\n`).join('')}}\n#endif\n`;
const CXX_NAMES = {
  'stddef.h': 'ptrdiff_t size_t',
  'stdio.h': 'FILE fpos_t size_t clearerr fclose feof ferror fflush fgetc fgetpos fgets fopen fprintf fputc fputs fread freopen fscanf fseek fsetpos ftell fwrite getc getchar gets perror printf putc putchar puts remove rename rewind scanf setbuf setvbuf sprintf sscanf vsscanf tmpfile tmpnam ungetc vfprintf vprintf vsprintf',
  'stdlib.h': 'div_t ldiv_t size_t abort abs atexit atof atoi atol bsearch calloc div exit free getenv labs ldiv malloc mblen mbstowcs mbtowc qsort rand realloc srand strtod strtol strtoul system wcstombs wctomb',
  'string.h': 'size_t memchr memcmp memcpy memmove memset strcat strchr strcmp strcoll strcpy strcspn strerror strlen strncat strncmp strncpy strpbrk strrchr strspn strstr strtok strxfrm',
  'math.h': 'acos asin atan atan2 ceil cos cosh exp fabs floor fmod frexp ldexp log log10 modf pow sin sinh sqrt tan tanh',
  'time.h': 'clock_t size_t time_t tm asctime clock ctime difftime gmtime localtime mktime strftime time',
  'ctype.h': 'isalnum isalpha iscntrl isdigit isgraph islower isprint ispunct isspace isupper isxdigit tolower toupper',
  'signal.h': 'sig_atomic_t raise signal',
  'setjmp.h': 'jmp_buf longjmp',
  'stdarg.h': 'va_list',
  // what PRISM's wchar.h, wctype.h and locale.h declare of C95's and C90's lists, no more
  'wchar.h': 'mbstate_t wint_t size_t wcslen wcscpy wcscat wcsncpy wcscmp wcsncmp mbrtowc wcrtomb mbrlen mbsinit btowc wctob wcsxfrm wcschr wmemcpy wmemmove wmemset wmemcmp wmemchr swscanf',
  'wctype.h': 'wint_t iswprint iswspace',
  'locale.h': 'lconv setlocale localeconv',
  // errno is a variable here, not glibc's macro: STLport's <cerrno> then says using ::errno in std
  'errno.h': 'errno',
};
const cxxC = (h) => CXX_C(h, (CXX_NAMES[h] ?? '').split(' ').filter(Boolean));
/*
 * <cmath> adds abs for the floating types (26.5/6), which STLport's own <cmath> imports
 * (_STLP_HAS_NATIVE_FLOAT_ABS). The float and long double overloads of the other functions are not
 * here yet: they would change which function a C++ program's sqrt(1.0f) calls.
 */
const CXX_CMATH = cxxC('math.h') + `#if defined(__cplusplus) && !defined(_PRISM_CXX_CMATH_ABS)
#define _PRISM_CXX_CMATH_ABS
#include <stdlib.h>
namespace std {
  using ::abs;
  inline double abs(double x) { return fabs(x); }
  inline float abs(float x) { return (float)fabs(x); }
#if __SIZEOF_LONG_DOUBLE__ == 8
  inline long double abs(long double x) { return fabs(x); }
#endif
}
#endif
`;
/*
 * The C++ runtime's own headers, <exception>, <new> and <typeinfo> (18.4-18.6): what libsupc++
 * supplies to every C++ library, STLport 4.6.2 included, which reaches them as <../include/new>.
 *
 * The handlers are kept per unit -- an inline function's static is the unit's own here -- and
 * nothing calls them: new is malloc and never throws, an exception with no handler stops the run
 * in the runtime, and uncaught_exception() is false because no destructor runs while one is in
 * flight (sema-stmt.js 'try'). type_info is a name, not polymorphic: typeid (sema-expr.js) makes
 * one per type and unit, so == compares the names.
 */
const CXX_EXCEPTION = `#ifndef _PRISM_CXX_EXCEPTION
#define _PRISM_CXX_EXCEPTION
#include <stdlib.h>
namespace std {
  class exception {
  public:
    exception() throw() {}
    virtual ~exception() throw() {}
    virtual const char *what() const throw() { return "std::exception"; }
  };
  class bad_exception : public exception {
  public:
    bad_exception() throw() {}
    virtual ~bad_exception() throw() {}
    virtual const char *what() const throw() { return "std::bad_exception"; }
  };
  typedef void (*terminate_handler)();
  typedef void (*unexpected_handler)();
  inline terminate_handler *__prism_terminate_slot() { static terminate_handler h = 0; return &h; }
  inline unexpected_handler *__prism_unexpected_slot() { static unexpected_handler h = 0; return &h; }
  inline terminate_handler set_terminate(terminate_handler f) throw() { terminate_handler o = *__prism_terminate_slot(); *__prism_terminate_slot() = f; return o; }
  inline unexpected_handler set_unexpected(unexpected_handler f) throw() { unexpected_handler o = *__prism_unexpected_slot(); *__prism_unexpected_slot() = f; return o; }
  inline void terminate() { if (*__prism_terminate_slot()) (*__prism_terminate_slot())(); abort(); }
  inline void unexpected() { if (*__prism_unexpected_slot()) (*__prism_unexpected_slot())(); terminate(); }
  inline bool uncaught_exception() throw() { return false; }
}
#endif
`;
const CXX_NEW = `#ifndef _PRISM_CXX_NEW
#define _PRISM_CXX_NEW
#include <stddef.h>
#include <exception>
namespace std {
  class bad_alloc : public exception {
  public:
    bad_alloc() throw() {}
    virtual ~bad_alloc() throw() {}
    virtual const char *what() const throw() { return "std::bad_alloc"; }
  };
  struct nothrow_t {};
  static const nothrow_t nothrow = nothrow_t();
  typedef void (*new_handler)();
  inline new_handler *__prism_new_slot() { static new_handler h = 0; return &h; }
  inline new_handler set_new_handler(new_handler f) throw() { new_handler o = *__prism_new_slot(); *__prism_new_slot() = f; return o; }
}
void *operator new(size_t) throw(std::bad_alloc);
void *operator new[](size_t) throw(std::bad_alloc);
void operator delete(void *) throw();
void operator delete[](void *) throw();
void *operator new(size_t, const std::nothrow_t &) throw();
void *operator new[](size_t, const std::nothrow_t &) throw();
void operator delete(void *, const std::nothrow_t &) throw();
void operator delete[](void *, const std::nothrow_t &) throw();
inline void *operator new(size_t, void *p) throw() { return p; }
inline void *operator new[](size_t, void *p) throw() { return p; }
inline void operator delete(void *, void *) throw() {}
inline void operator delete[](void *, void *) throw() {}
#endif
`;
const CXX_TYPEINFO = `#ifndef _PRISM_CXX_TYPEINFO
#define _PRISM_CXX_TYPEINFO
#include <exception>
namespace std {
  class type_info {
  public:
    const char *__name;
    const char *name() const { return __name; }
    bool operator==(const type_info &o) const { return __cmp(o) == 0; }
    bool operator!=(const type_info &o) const { return __cmp(o) != 0; }
    bool before(const type_info &o) const { return __cmp(o) < 0; }
    int __cmp(const type_info &o) const {
      const unsigned char *a = (const unsigned char *)__name, *b = (const unsigned char *)o.__name;
      while (*a && *a == *b) { a++; b++; }
      return *a - *b;
    }
  };
  class bad_cast : public exception {
  public:
    bad_cast() throw() {}
    virtual ~bad_cast() throw() {}
    virtual const char *what() const throw() { return "std::bad_cast"; }
  };
  class bad_typeid : public exception {
  public:
    bad_typeid() throw() {}
    virtual ~bad_typeid() throw() {}
    virtual const char *what() const throw() { return "std::bad_typeid"; }
  };
}
#endif
`;
/*
 * The part of std::string the corpus uses -- Chromium B.S.U.'s Audio.cpp builds an amixer command
 * with it: construction from a C string, copy, +=, c_str() and size(). Written in C++ for src/cxx,
 * on malloc. Not the library: no embedded NULs, no iterators, no find, no operator+.
 */
const CXX_STRING = `#ifndef _PRISM_CXX_STRING
#define _PRISM_CXX_STRING
#include <stdlib.h>
#include <string.h>
namespace std {
class string {
  char *p_;
  size_t n_;
  void set(const char *s, size_t n) { p_ = (char *)malloc(n + 1); memcpy(p_, s, n); p_[n] = 0; n_ = n; }
public:
  string() { set("", 0); }
  string(const char *s) { set(s, strlen(s)); }
  string(const string &o) { set(o.p_, o.n_); }
  ~string() { free(p_); }
  string &operator=(const string &o) { if (this != &o) { free(p_); set(o.p_, o.n_); } return *this; }
  string &operator+=(const char *s) {
    size_t m = strlen(s);
    char *q = (char *)malloc(n_ + m + 1);
    memcpy(q, p_, n_); memcpy(q + n_, s, m + 1);
    free(p_); p_ = q; n_ += m;
    return *this;
  }
  string &operator+=(const string &o) { return *this += o.p_; }
  const char *c_str() const { return p_; }
  size_t size() const { return n_; }
  size_t length() const { return n_; }
};
}
#endif
`;
/* ...and of std::stringstream: ints and C strings written in, str() read out. */
const CXX_SSTREAM = `#ifndef _PRISM_CXX_SSTREAM
#define _PRISM_CXX_SSTREAM
#include <string>
#include <stdio.h>
namespace std {
class stringstream {
  string s_;
public:
  stringstream &operator<<(int v) { char b[16]; sprintf(b, "%d", v); s_ += b; return *this; }
  stringstream &operator<<(const char *v) { s_ += v; return *this; }
  string str() const { return s_; }
};
}
#endif
`;

export const HEADERS = {
  ...WIN32_HEADERS,
  'd3d9.h': D3D9_H,
  'dsound.h': DSOUND_H,
  'prism/dsound8.h': DSOUND_H,       // for src/env/dsound.c: a game may ship an older dsound.h (Quake's is DirectX 5's)
  'dinput.h': DINPUT_H,
  'olectl.h': OLECTL_H,
  'crtdbg.h': CRTDBG_H,
  'X11/Xlib.h': XLIB,
  'X11/Xutil.h': XUTIL,
  /*
   * What an extension's client library is written against, for one whose server side is absent here: Doom 3 links
   * NVIDIA's libXNVCtrl (sys/linux/libXNVCtrl), which asks for NV-CONTROL and gives up when the server has none.
   * The wire types are Xmd.h's and Xproto.h's; the request macros are Xlibint.h's, through _XGetRequest as modern
   * Xlib has them. x11.js answers XInitExtension with NULL, so no request is ever built -- one that were would be
   * refused by name.
   */
  'X11/Xmd.h': `
#ifndef _PRISM_XMD_H
#define _PRISM_XMD_H
typedef unsigned int CARD32;
typedef unsigned short CARD16;
typedef unsigned char CARD8;
typedef int INT32;
typedef short INT16;
typedef signed char INT8;
typedef CARD8 BYTE;
typedef CARD8 BOOL;
#define B32
#define B16
#endif
`,
  'X11/Xproto.h': `
#ifndef _PRISM_XPROTO_H
#define _PRISM_XPROTO_H
#include <X11/Xmd.h>
#define X_Reply 1
#define X_Error 0
#define xTrue 1
#define xFalse 0
typedef struct { BYTE type, data1; CARD16 sequenceNumber; CARD32 length, data00, data01, data02, data03, data04, data05; } xGenericReply;
typedef union { xGenericReply generic; } xReply;
typedef struct { BYTE type, errorCode; CARD16 sequenceNumber; CARD32 resourceID; CARD16 minorCode; CARD8 majorCode, pad1;
    CARD32 pad3, pad4, pad5, pad6, pad7; } xError;
typedef struct { struct { BYTE type, detail; CARD16 sequenceNumber; } u; CARD32 pad[7]; } xEvent;
#endif
`,
  'X11/Xlibint.h': `
#ifndef _PRISM_XLIBINT_H
#define _PRISM_XLIBINT_H
#include <X11/Xlib.h>
#include <X11/Xproto.h>
#include <stdlib.h>
/* Xlib's allocator is the C library's */
#define Xmalloc(size) malloc(size)
#define Xcalloc(n, size) calloc(n, size)
#define Xrealloc(p, size) realloc(p, size)
#define Xfree(p) free(p)
#define LockDisplay(d)
#define UnlockDisplay(d)
#define SyncHandle()
#define GetReq(name, req) (req = (x##name##Req *)_XGetRequest(dpy, X_##name, sz_x##name##Req))
#define GetReqExtra(name, n, req) (req = (x##name##Req *)_XGetRequest(dpy, X_##name, sz_x##name##Req + (n)))
void *_XGetRequest(Display *dpy, CARD8 type, size_t len);
Status _XReply(Display *dpy, xReply *rep, int extra, Bool discard);
void _XRead(Display *dpy, char *data, long size);
void _XEatData(Display *dpy, unsigned long n);
unsigned long _XSetLastRequestRead(Display *dpy, xGenericReply *rep);
#endif
`,
  'X11/extensions/Xext.h': `
#ifndef _PRISM_XEXT_H
#define _PRISM_XEXT_H
#include <X11/Xlib.h>
int XMissingExtension(Display *dpy, const char *ext_name);
#endif
`,
  /*
   * <X11/XKBlib.h>: what a client asks of the keyboard extension before using it. XkbQueryExtension answers that the
   * server has none (src/env/x11.js), so Doom 3's input.cpp keeps have_xkb false and maps keys without it.
   */
  'X11/XKBlib.h': `
#ifndef _PRISM_XKBLIB_H
#define _PRISM_XKBLIB_H
#include <X11/Xlib.h>
#ifndef _PRISM_KEYCODE_DEFINED
#define _PRISM_KEYCODE_DEFINED
typedef unsigned char KeyCode;
#endif
#define XkbMajorVersion 1
#define XkbMinorVersion 0
#define XkbUseCoreKbd 0x0100
typedef struct _XkbStateRec {
    unsigned char group, locked_group;
    unsigned short base_group, latched_group;
    unsigned char mods, base_mods, latched_mods, locked_mods, compat_state;
    unsigned char grab_mods, compat_grab_mods, lookup_mods, compat_lookup_mods;
    unsigned short ptr_buttons;
} XkbStateRec, *XkbStatePtr;
Bool XkbLibraryVersion(int *major, int *minor);
Bool XkbQueryExtension(Display *dpy, int *opcode, int *event, int *error, int *major, int *minor);
Status XkbGetState(Display *dpy, unsigned int device, XkbStatePtr state);
KeySym XkbKeycodeToKeysym(Display *dpy, KeyCode kc, int group, int level);
Bool XkbSetDetectableAutoRepeat(Display *dpy, Bool detectable, Bool *supported);
#endif
`,
  /*
   * <X11/extensions/XTest.h>: input made by a client, as the device would make it (src/env/x11.js routes it
   * through the same delivery as the page's). tests/x11/xevents.c drives a real server and PRISM alike with it.
   */
  'X11/extensions/XTest.h': `
#ifndef _PRISM_XTEST_H
#define _PRISM_XTEST_H
#include <X11/Xlib.h>
Bool XTestQueryExtension(Display *d, int *event_base, int *error_base, int *major, int *minor);
int XTestFakeKeyEvent(Display *d, unsigned int keycode, Bool is_press, unsigned long delay);
int XTestFakeButtonEvent(Display *d, unsigned int button, Bool is_press, unsigned long delay);
int XTestFakeMotionEvent(Display *d, int screen, int x, int y, unsigned long delay);
int XTestFakeRelativeMotionEvent(Display *d, int x, int y, unsigned long delay);
#endif
`,
  'X11/Xatom.h': XATOM,
  'X11/keysym.h': KEYSYMDEF,
  'X11/extensions/XShm.h': XSHM,
  /*
   * XFree86-DGA as XFree86 3.x's xf86dga.h (v3.5, 1996) declares it, the client half. The server
   * (src/env/x11.js) has its mouse, which GLQuake, Quake II 3.21, Quake III and Enemy Territory read by
   * default; direct framebuffer access is refused.
   */
  'X11/extensions/xf86vmode.h': XF86VMODE_H,
  'X11/extensions/xf86dga.h': `
#ifndef _XF86DGA_H_
#define _XF86DGA_H_
#include <X11/Xlib.h>
#define X_XF86DGAQueryVersion 0
#define X_XF86DGAGetVideoLL 1
#define X_XF86DGADirectVideo 2
#define X_XF86DGAGetViewPortSize 3
#define X_XF86DGASetViewPort 4
#define X_XF86DGAGetVidPage 5
#define X_XF86DGASetVidPage 6
#define X_XF86DGAInstallColormap 7
#define X_XF86DGAQueryDirectVideo 8
#define X_XF86DGAViewPortChanged 9
#define XF86DGADirectPresent 0x0001
#define XF86DGADirectGraphics 0x0002
#define XF86DGADirectMouse 0x0004
#define XF86DGADirectKeyb 0x0008
#define XF86DGAHasColormap 0x0100
#define XF86DGADirectColormap 0x0200
#define XF86DGANumberEvents 0
#define XF86DGAClientNotLocal 0
#define XF86DGANoDirectVideoMode 1
#define XF86DGAScreenNotActive 2
#define XF86DGADirectNotActivated 3
#define XF86DGANumberErrors (XF86DGADirectNotActivated + 1)
Bool XF86DGAQueryVersion(Display *dpy, int *majorVersion, int *minorVersion);
Bool XF86DGAQueryExtension(Display *dpy, int *event_base, int *error_base);
Status XF86DGAGetVideoLL(Display *dpy, int screen, int *base, int *width, int *bank_size, int *ram_size);
Status XF86DGAGetVideo(Display *dpy, int screen, char **base, int *width, int *bank_size, int *ram_size);
Status XF86DGADirectVideo(Display *dpy, int screen, int enable);
Status XF86DGADirectVideoLL(Display *dpy, int screen, int enable);
Status XF86DGAGetViewPortSize(Display *dpy, int screen, int *width, int *height);
Status XF86DGASetViewPort(Display *dpy, int screen, int x, int y);
Status XF86DGAGetVidPage(Display *dpy, int screen, int *vid_page);
Status XF86DGASetVidPage(Display *dpy, int screen, int vid_page);
Status XF86DGAInstallColormap(Display *dpy, int screen, Colormap cmap);
int XF86DGAForkApp(int screen);
Status XF86DGAQueryDirectVideo(Display *dpy, int screen, int *flags);
Bool XF86DGAViewPortChanged(Display *dpy, int screen, int n);
#endif
`,
  'X11/extensions/XInput.h': XINPUT,
  'X11/extensions/XI.h': XINPUT,
  'values.h': `
#define MAXINT 2147483647
#define MININT (-2147483647-1)
#define MAXSHORT 32767
#define MINSHORT (-32768)
#define MAXLONG 2147483647
#define MINLONG (-2147483647-1)
#define MAXDOUBLE 1.7976931348623157e308
#define MINDOUBLE 2.2250738585072014e-308
`,
  'sys/ipc.h': `
#include <sys/types.h>
typedef int key_t;
struct ipc_perm { key_t __key; uid_t uid; gid_t gid; uid_t cuid; gid_t cgid; mode_t mode; };
#define IPC_PRIVATE 0
#define IPC_CREAT 01000
#define IPC_EXCL 02000
#define IPC_RMID 0
#define IPC_SET 1
#define IPC_STAT 2
`,
  'sys/shm.h': `
#ifndef _PRISM_SYS_SHM_H
#define _PRISM_SYS_SHM_H
#include <sys/ipc.h>
/*
 * Declared so Doom's shared-memory path COMPILES; it is never taken, because XShmQueryExtension
 * answers no. shmget failing is the ordinary answer on a machine without SysV shared memory.
 */
struct shmid_ds { struct ipc_perm shm_perm; int shm_segsz; long shm_atime, shm_dtime, shm_ctime;
                  int shm_cpid, shm_lpid, shm_nattch; };
int shmget(key_t key, size_t size, int flag);
void *shmat(int id, const void *addr, int flag);
int shmdt(const void *addr);
int shmctl(int id, int cmd, struct shmid_ds *buf);
#endif
`,
  // a local socket's address, glibc's i386 layout (110 bytes); there are no sockets to bind it to
  'sys/un.h': "#ifndef _PRISM_SYS_UN_H\n#define _PRISM_SYS_UN_H\n#include <sys/socket.h>\nstruct sockaddr_un { unsigned short sun_family; char sun_path[108]; };\n#endif\n",
  'sys/socket.h': `
#ifndef _PRISM_SYS_SOCKET_H
#define _PRISM_SYS_SOCKET_H
#include <sys/types.h>
struct sockaddr { unsigned short sa_family; char sa_data[14]; };
int socket(int domain, int type, int protocol);
int bind(int fd, const struct sockaddr *addr, unsigned int len);
int sendto(int fd, const void *buf, size_t n, int flags, const struct sockaddr *to, unsigned int tolen);
int recvfrom(int fd, void *buf, size_t n, int flags, struct sockaddr *from, unsigned int *fromlen);
int recv(int fd, void *buf, size_t n, int flags);
int send(int fd, const void *buf, size_t n, int flags);
#ifndef _PRISM_ACCEPT
#define _PRISM_ACCEPT
int accept(int fd, struct sockaddr *addr, unsigned int *len);
#endif
int setsockopt(int fd, int level, int name, const void *val, unsigned int len);
int getsockopt(int fd, int level, int name, void *val, unsigned int *len);
int getpeername(int fd, struct sockaddr *addr, unsigned int *len);
int getsockname(int fd, struct sockaddr *addr, unsigned int *len);
int shutdown(int fd, int how);
int socketpair(int domain, int type, int protocol, int sv[2]);
#define SHUT_RD 0
#define SHUT_WR 1
#define SHUT_RDWR 2
/* Scatter/gather sends, as glibc lays out struct msghdr on i386 (ENet's unix.c uses them). */
#include <sys/uio.h>
struct msghdr { void *msg_name; unsigned int msg_namelen; struct iovec *msg_iov; size_t msg_iovlen;
                void *msg_control; size_t msg_controllen; int msg_flags; };
ssize_t sendmsg(int fd, const struct msghdr *msg, int flags);
ssize_t recvmsg(int fd, struct msghdr *msg, int flags);
#define MSG_TRUNC 0x20
#define MSG_NOSIGNAL 0x4000
#define MSG_OOB 1
#define MSG_PEEK 2
#define MSG_WAITALL 0x100
typedef unsigned short sa_family_t;
struct linger { int l_onoff; int l_linger; };
#define SOMAXCONN 4096
#ifndef _PRISM_SOCKET_MORE
#define _PRISM_SOCKET_MORE
typedef unsigned int socklen_t;
int listen(int fd, int backlog);
int connect(int fd, const struct sockaddr *addr, unsigned int len);
#endif
#define AF_INET 2
#define AF_INET6 10
#define PF_INET6 10
#ifndef AF_UNSPEC
#define AF_UNSPEC 0
#define AF_UNIX 1
#endif
#define PF_INET 2
#define PF_UNSPEC 0
#define PF_UNIX 1
#define PF_LOCAL 1
#define AF_LOCAL 1
/* room for any address, glibc's 128 bytes */
struct sockaddr_storage { unsigned short ss_family; char __ss_padding[122]; unsigned long __ss_align; };
#define FIONBIO 0x5421
#define MSG_DONTWAIT 0x40
#define SOCK_DGRAM 2
#define SOCK_RAW 3
#ifndef SOCK_STREAM
#define SOCK_STREAM 1
#endif
#define SOL_SOCKET 1
#ifndef SO_ERROR
#define SO_ERROR 4
#ifndef SO_REUSEADDR
#define SO_REUSEADDR 2
#endif
#define SO_SNDBUF 7
#define SO_RCVBUF 8
#define SO_KEEPALIVE 9
#endif
#define IPPROTO_ICMP 1
#define IPPROTO_TCP 6
#define IPPROTO_UDP 17
#define IPPROTO_IPV6 41
#define IPPROTO_IP 0
#define SOL_IP 0
#define SO_BROADCAST 6
/* the rest of Linux's (asm-generic/socket.h) */
#define SO_TYPE 3
#define SO_LINGER 13
#define SO_RCVTIMEO 20
#define SO_SNDTIMEO 21
#endif
`,
  'netinet/in.h': `
#ifndef _PRISM_NETINET_IN_H
#define _PRISM_NETINET_IN_H
/* glibc's reaches size_t through <sys/socket.h>; a unit may include this first. */
#include <stddef.h>
typedef unsigned int in_addr_t;
typedef unsigned short in_port_t;
struct in_addr { in_addr_t s_addr; };
struct sockaddr_in { unsigned short sin_family; unsigned short sin_port; struct in_addr sin_addr; char sin_zero[8]; };
/* glibc's i386 layout (28 bytes). Nothing here opens an IPv6 socket; programs name the type. */
struct in6_addr { union { unsigned char __u6_addr8[16]; unsigned short __u6_addr16[8]; unsigned int __u6_addr32[4]; } __in6_u; };
#define s6_addr __in6_u.__u6_addr8
#define s6_addr16 __in6_u.__u6_addr16
#define s6_addr32 __in6_u.__u6_addr32
struct sockaddr_in6 { unsigned short sin6_family; unsigned short sin6_port; unsigned int sin6_flowinfo; struct in6_addr sin6_addr; unsigned int sin6_scope_id; };
#define IN6ADDR_ANY_INIT { { { 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0 } } }
#define IN6ADDR_LOOPBACK_INIT { { { 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,1 } } }
static const struct in6_addr in6addr_any = IN6ADDR_ANY_INIT, in6addr_loopback = IN6ADDR_LOOPBACK_INIT;
int gethostname(char *name, size_t len);
unsigned short htons(unsigned short v);
unsigned short ntohs(unsigned short v);
unsigned int htonl(unsigned int v);
unsigned int ntohl(unsigned int v);
/* glibc's <bits/in.h>: the IPPROTO_IP option asking for extended error reports. */
#define IP_RECVERR 11
#define INET_ADDRSTRLEN 16
#define INET6_ADDRSTRLEN 46
#define INADDR_ANY 0
#define INADDR_BROADCAST 0xffffffff
#define INADDR_NONE 0xffffffff
#define INADDR_LOOPBACK 0x7f000001
#define IPPORT_USERRESERVED 5000
/* Multicast, as glibc's <bits/in.h> numbers the IPPROTO_IP options and lays out their arguments. */
struct ip_mreq { struct in_addr imr_multiaddr; struct in_addr imr_interface; };
struct ipv6_mreq { struct in6_addr ipv6mr_multiaddr; unsigned int ipv6mr_interface; };
struct ip_mreqn { struct in_addr imr_multiaddr; struct in_addr imr_address; int imr_ifindex; };
#define IP_MULTICAST_IF 32
#define IP_MULTICAST_TTL 33
#define IP_MULTICAST_LOOP 34
#define IP_ADD_MEMBERSHIP 35
#define IP_DROP_MEMBERSHIP 36
#endif
`,
  'arpa/inet.h': `
#ifndef _PRISM_ARPA_INET_H
#define _PRISM_ARPA_INET_H
#include <netinet/in.h>
unsigned int inet_addr(const char *s);
char *inet_ntoa(struct in_addr in);
int inet_aton(const char *s, struct in_addr *addr);
const char *inet_ntop(int family, const void *addr, char *buf, unsigned int size);
int inet_pton(int family, const char *s, void *addr);
#endif
`,
  /* glibc's numbers. Nothing reads a log here: the functions do nothing. */
  'syslog.h': `
#ifndef _PRISM_SYSLOG_H
#define _PRISM_SYSLOG_H
#define LOG_EMERG 0
#define LOG_ALERT 1
#define LOG_CRIT 2
#define LOG_ERR 3
#define LOG_WARNING 4
#define LOG_NOTICE 5
#define LOG_INFO 6
#define LOG_DEBUG 7
#define LOG_KERN (0<<3)
#define LOG_USER (1<<3)
#define LOG_MAIL (2<<3)
#define LOG_DAEMON (3<<3)
#define LOG_AUTH (4<<3)
#define LOG_SYSLOG (5<<3)
#define LOG_LPR (6<<3)
#define LOG_NEWS (7<<3)
#define LOG_UUCP (8<<3)
#define LOG_CRON (9<<3)
#define LOG_AUTHPRIV (10<<3)
#define LOG_LOCAL0 (16<<3)
#define LOG_LOCAL1 (17<<3)
#define LOG_LOCAL2 (18<<3)
#define LOG_LOCAL3 (19<<3)
#define LOG_LOCAL4 (20<<3)
#define LOG_LOCAL5 (21<<3)
#define LOG_LOCAL6 (22<<3)
#define LOG_LOCAL7 (23<<3)
#define LOG_PID 0x01
#define LOG_CONS 0x02
#define LOG_ODELAY 0x04
#define LOG_NDELAY 0x08
#define LOG_NOWAIT 0x10
#define LOG_PERROR 0x20
#define LOG_MASK(p) (1 << (p))
#define LOG_UPTO(p) ((1 << ((p) + 1)) - 1)
void openlog(const char *ident, int option, int facility);
void syslog(int priority, const char *format, ...);
void closelog(void);
int setlogmask(int mask);
#endif
`,
  'ifaddrs.h': `
#ifndef _PRISM_IFADDRS_H
#define _PRISM_IFADDRS_H
#include <sys/socket.h>
/* glibc's layout: ifa_broadaddr and ifa_dstaddr share one pointer. */
struct ifaddrs {
    struct ifaddrs *ifa_next;
    char *ifa_name;
    unsigned int ifa_flags;
    struct sockaddr *ifa_addr;
    struct sockaddr *ifa_netmask;
    union { struct sockaddr *ifu_broadaddr; struct sockaddr *ifu_dstaddr; } ifa_ifu;
    void *ifa_data;
};
#ifndef ifa_broadaddr
#define ifa_broadaddr ifa_ifu.ifu_broadaddr
#endif
#ifndef ifa_dstaddr
#define ifa_dstaddr ifa_ifu.ifu_dstaddr
#endif
#ifdef __cplusplus
extern "C" {
#endif
int getifaddrs(struct ifaddrs **ifap);
void freeifaddrs(struct ifaddrs *ifa);
#ifdef __cplusplus
}
#endif
#endif
`,
  'netdb.h': `
#ifndef _PRISM_NETDB_H
#define _PRISM_NETDB_H
/* glibc's <netdb.h> brings <netinet/in.h> (and through it <sys/socket.h>): Craft's client.c includes
   netdb.h alone and fills a struct sockaddr_in. */
#include <sys/socket.h>
#include <netinet/in.h>
struct hostent { char *h_name; char **h_aliases; int h_addrtype; int h_length; char **h_addr_list; };
/* The pre-4.2BSD name for the first address, kept by glibc for backward compatibility. */
#define h_addr h_addr_list[0]
struct hostent *gethostbyname(const char *name);
struct hostent *gethostbyaddr(const void *addr, unsigned int len, int type);
struct servent { char *s_name; char **s_aliases; int s_port; char *s_proto; };
struct servent *getservbyname(const char *name, const char *proto);
/* The reentrant lookups, as glibc declares them (ENet's configure finds them on Linux). */
#include <stddef.h>
int gethostbyname_r(const char *name, struct hostent *ret, char *buf, size_t buflen, struct hostent **result, int *h_errnop);
int gethostbyaddr_r(const void *addr, unsigned int len, int type, struct hostent *ret, char *buf, size_t buflen, struct hostent **result, int *h_errnop);
#define HOST_NOT_FOUND 1
#define TRY_AGAIN 2
#define NO_RECOVERY 3
#define NO_DATA 4
int *__h_errno_location(void);
#define h_errno (*__h_errno_location())
/* getaddrinfo, glibc's i386 layout and numbers (<netdb.h>). */
struct sockaddr;
struct addrinfo { int ai_flags; int ai_family; int ai_socktype; int ai_protocol; unsigned int ai_addrlen;
                  struct sockaddr *ai_addr; char *ai_canonname; struct addrinfo *ai_next; };
#define AI_PASSIVE 0x0001
#define AI_CANONNAME 0x0002
#define AI_NUMERICHOST 0x0004
#define AI_V4MAPPED 0x0008
#define AI_ALL 0x0010
#define AI_ADDRCONFIG 0x0020
#define AI_NUMERICSERV 0x0400
#define EAI_BADFLAGS -1
#define EAI_NONAME -2
#define EAI_AGAIN -3
#define EAI_FAIL -4
#define EAI_FAMILY -6
#define EAI_SOCKTYPE -7
#define EAI_SERVICE -8
#define EAI_MEMORY -10
#define EAI_SYSTEM -11
#define EAI_OVERFLOW -12
int getaddrinfo(const char *node, const char *service, const struct addrinfo *hints, struct addrinfo **res);
void freeaddrinfo(struct addrinfo *res);
const char *gai_strerror(int code);
#define NI_MAXHOST 1025
#define NI_MAXSERV 32
#define NI_NUMERICHOST 1
#define NI_NUMERICSERV 2
#define NI_NOFQDN 4
#define NI_NAMEREQD 8
#define NI_DGRAM 16
int getnameinfo(const struct sockaddr *sa, unsigned int salen, char *host, unsigned int hostlen, char *serv, unsigned int servlen, int flags);
#endif
`,
  /* poll(2), glibc's i386 layout. Like the sockets it watches, it answers that nothing can be. */
  'sys/poll.h': `
#ifndef _PRISM_SYS_POLL_H
#define _PRISM_SYS_POLL_H
struct pollfd { int fd; short events; short revents; };
typedef unsigned long nfds_t;
int poll(struct pollfd *fds, nfds_t nfds, int timeout);
#define POLLIN 0x001
#define POLLPRI 0x002
#define POLLOUT 0x004
#define POLLERR 0x008
#define POLLHUP 0x010
#define POLLNVAL 0x020
#endif
`,
  'poll.h': '#include <sys/poll.h>\n',
  /*
   * OSS, the sound interface a Linux program of this era writes to. The numbers were all 0 while it
   * was a stub, which meant every ioctl looked like every other one; they are distinct now because
   * src/env/dsp.js switches on them. Not the kernel's own _SIOWR-encoded values: PRISM supplies both
   * the header and the driver, so they are one thing in two places, and a made-up encoding that
   * matches is more honest than a real one that is not implemented.
   *
   * The set is what Doom's i_sound.c and Quake's snd_linux.c actually name, and nothing else.
   */
  'linux/soundcard.h': `
#ifndef _PRISM_SOUNDCARD_H
#define _PRISM_SOUNDCARD_H
#define SNDCTL_DSP_RESET       0x5000
#define SNDCTL_DSP_SYNC        0x5001
#define SNDCTL_DSP_SPEED       0x5002
#define SNDCTL_DSP_STEREO      0x5003
#define SNDCTL_DSP_GETBLKSIZE  0x5004
#define SNDCTL_DSP_SETFMT      0x5005
#define SNDCTL_DSP_CHANNELS    0x5006
#define SNDCTL_DSP_POST        0x5009
#define SNDCTL_DSP_SETFRAGMENT 0x500a
#define SNDCTL_DSP_GETFMTS     0x500b
#define SNDCTL_DSP_GETOSPACE   0x500c
#define SNDCTL_DSP_GETISPACE   0x500d
#define SNDCTL_DSP_NONBLOCK    0x500e
#define SNDCTL_DSP_GETCAPS     0x500f
#define SNDCTL_DSP_GETOPTR     0x5012
#define SNDCTL_DSP_SETTRIGGER  0x5010
#define PCM_ENABLE_OUTPUT      0x0002
#define DSP_CAP_TRIGGER        0x1000
#define DSP_CAP_MMAP           0x2000
#define AFMT_U8                0x0008
#define AFMT_S16_LE            0x0010
struct audio_buf_info { int fragments, fragstotal, fragsize, bytes; };
struct count_info { int bytes; int blocks; int ptr; };
#endif
`,
  'errnos.h': '#include <errno.h>\n',
  'alloca.h': 'void *alloca(unsigned long n);\n',
  /* POSIX's path splitting. Both may write into their argument, as POSIX lets them (and glibc's
     <libgen.h> versions do): the trailing slashes are cut where they stand. */
  'libgen.h': '#ifndef _PRISM_LIBGEN_H\n#define _PRISM_LIBGEN_H\nchar *basename(char *path);\nchar *dirname(char *path);\n#endif\n',
  // MSVC's and glibc's malloc.h both declare alloca; MSVC's spells it _alloca too
  'malloc.h': '#include <stdlib.h>\nvoid *alloca(unsigned long n);\nvoid *_alloca(unsigned long n);\nsize_t malloc_usable_size(void *p);\n#define _msize(p) malloc_usable_size(p)\n/* defined in win32.c */\nvoid *_aligned_malloc(size_t size, size_t align);\nvoid _aligned_free(void *p);\n',
  /*
   * <pthread.h>, its types in glibc's i386 sizes (a program embeds them in its own structures) and the calls Doom 3's
   * posix layer makes. Declarations: there is one thread of control here, and what pthread_create does with a
   * second is the environment's to answer -- src/env has no thread yet.
   */
  'pthread.h': `
#ifndef _PRISM_PTHREAD_H
#define _PRISM_PTHREAD_H
#include <time.h>
/* the POSIX options a threaded program tests for (glibc's values; it says them in unistd.h, which PRISM's
   does not, because only a build with the pthread environment has threads -- CPython's thread.c looks
   here too). The stack size an attribute carries is honoured. */
#define _POSIX_THREADS 200112L
#define _POSIX_THREAD_ATTR_STACKSIZE 200112L
#define PTHREAD_STACK_MIN 16384
typedef unsigned long pthread_t;
typedef union { char __size[36]; long __align; } pthread_attr_t;
typedef union { char __size[24]; long __align; } pthread_mutex_t;
typedef union { char __size[4]; int __align; } pthread_mutexattr_t;
typedef union { char __size[48]; long long __align; } pthread_cond_t;
typedef union { char __size[4]; int __align; } pthread_condattr_t;
typedef unsigned int pthread_key_t;
typedef int pthread_once_t;
#define PTHREAD_CREATE_JOINABLE 0
#define PTHREAD_CREATE_DETACHED 1
#define PTHREAD_MUTEX_NORMAL 0
#define PTHREAD_MUTEX_RECURSIVE 1
#define PTHREAD_MUTEX_ERRORCHECK 2
#define PTHREAD_MUTEX_DEFAULT PTHREAD_MUTEX_NORMAL
#define PTHREAD_CANCEL_ENABLE 0
#define PTHREAD_CANCEL_DISABLE 1
#define PTHREAD_CANCEL_DEFERRED 0
#define PTHREAD_CANCEL_ASYNCHRONOUS 1
#define PTHREAD_CANCELED ((void *)-1)
#define PTHREAD_ONCE_INIT 0
#define PTHREAD_MUTEX_INITIALIZER { { 0 } }
#define PTHREAD_COND_INITIALIZER { { 0 } }
int pthread_create(pthread_t *thread, const pthread_attr_t *attr, void *(*start)(void *), void *arg);
int pthread_join(pthread_t thread, void **ret);
int pthread_detach(pthread_t thread);
pthread_t pthread_self(void);
int pthread_equal(pthread_t a, pthread_t b);
int pthread_setname_np(pthread_t thread, const char *name); /* glibc 2.12, _GNU_SOURCE (g++ defines it) */
void pthread_exit(void *ret);
int pthread_cancel(pthread_t thread);
void pthread_testcancel(void);
int pthread_setcancelstate(int state, int *old);
int pthread_setcanceltype(int type, int *old);
int pthread_attr_init(pthread_attr_t *attr);
int pthread_attr_destroy(pthread_attr_t *attr);
int pthread_attr_setdetachstate(pthread_attr_t *attr, int state);
int pthread_attr_getdetachstate(const pthread_attr_t *attr, int *state);
int pthread_attr_setstacksize(pthread_attr_t *attr, unsigned int size);
/* contention scope, glibc's values: every thread here is a worker of its own, a system thread, and like
   Linux the process scope is refused (ENOTSUP) */
#define PTHREAD_SCOPE_SYSTEM 0
#define PTHREAD_SCOPE_PROCESS 1
int pthread_attr_setscope(pthread_attr_t *attr, int scope);
int pthread_attr_getscope(const pthread_attr_t *attr, int *scope);
int pthread_mutex_init(pthread_mutex_t *m, const pthread_mutexattr_t *attr);
int pthread_mutex_destroy(pthread_mutex_t *m);
int pthread_mutex_lock(pthread_mutex_t *m);
int pthread_mutex_trylock(pthread_mutex_t *m);
int pthread_mutex_unlock(pthread_mutex_t *m);
int pthread_mutexattr_init(pthread_mutexattr_t *attr);
int pthread_mutexattr_destroy(pthread_mutexattr_t *attr);
int pthread_mutexattr_settype(pthread_mutexattr_t *attr, int type);
int pthread_cond_init(pthread_cond_t *c, const pthread_condattr_t *attr);
int pthread_cond_destroy(pthread_cond_t *c);
int pthread_cond_wait(pthread_cond_t *c, pthread_mutex_t *m);
int pthread_cond_timedwait(pthread_cond_t *c, pthread_mutex_t *m, const struct timespec *abstime);
int pthread_cond_signal(pthread_cond_t *c);
int pthread_cond_broadcast(pthread_cond_t *c);
int pthread_key_create(pthread_key_t *key, void (*destructor)(void *));
int pthread_key_delete(pthread_key_t key);
void *pthread_getspecific(pthread_key_t key);
int pthread_setspecific(pthread_key_t key, const void *value);
int pthread_once(pthread_once_t *once, void (*init)(void));
#endif
`,
  'sys/time.h': `
#ifndef _PRISM_SYS_TIME_H
#define _PRISM_SYS_TIME_H
/* Guarded whole: a second struct timezone is a second type in C++, and gettimeofday an ambiguous overload
   (SuperTuxKart's time.hpp includes <sys/time.h> after <curl/curl.h> has). */
#include <sys/types.h>
#ifndef _PRISM_TIMEVAL_DEFINED
#define _PRISM_TIMEVAL_DEFINED
struct timeval { long tv_sec; long tv_usec; };
#endif
struct timezone { int tz_minuteswest; int tz_dsttime; };
/* tz_dsttime's values, which glibc kept until 2.x (__USE_BSD): Abuse's timing.c names DST_USA. */
#define DST_NONE 0
#define DST_USA 1
#define DST_AUST 2
#define DST_WET 3
#define DST_MET 4
#define DST_EET 5
#define DST_CAN 6
struct itimerval { struct timeval it_interval; struct timeval it_value; };
int select(int n, fd_set *rd, fd_set *wr, fd_set *ex, struct timeval *timeout);
int gettimeofday(struct timeval *tv, struct timezone *tz);
/* glibc's (__USE_MISC); the comparison is an operator: timercmp(&a, &b, <). */
#define timerisset(t) ((t)->tv_sec || (t)->tv_usec)
#define timerclear(t) ((t)->tv_sec = (t)->tv_usec = 0)
#define timercmp(a, b, CMP) (((a)->tv_sec == (b)->tv_sec) ? ((a)->tv_usec CMP (b)->tv_usec) : ((a)->tv_sec CMP (b)->tv_sec))
#define timeradd(a, b, r) do { (r)->tv_sec = (a)->tv_sec + (b)->tv_sec; (r)->tv_usec = (a)->tv_usec + (b)->tv_usec; \
    if ((r)->tv_usec >= 1000000) { ++(r)->tv_sec; (r)->tv_usec -= 1000000; } } while (0)
#define timersub(a, b, r) do { (r)->tv_sec = (a)->tv_sec - (b)->tv_sec; (r)->tv_usec = (a)->tv_usec - (b)->tv_usec; \
    if ((r)->tv_usec < 0) { --(r)->tv_sec; (r)->tv_usec += 1000000; } } while (0)
int setitimer(int which, const struct itimerval *val, struct itimerval *old);
int getitimer(int which, struct itimerval *val);
#define ITIMER_REAL 0
#define ITIMER_VIRTUAL 1
#define ITIMER_PROF 2
#endif
`,
  'signal.h': `
#ifndef _PRISM_SIGNAL_H
#define _PRISM_SIGNAL_H
/*
 * sig_atomic_t is C89 (7.7): the type a handler and the interrupted program may share. Lua reaches
 * for it through llimits.h, which defines l_signalT as sig_atomic_t. Its absence surfaced as a parse
 * error on the volatile l_signalT field in lstate.h -- the typedef having quietly vanished.
 */
typedef int sig_atomic_t;
typedef void (*__sighandler_t)(int);
/* glibc's two public names for it: sig_t by default (__USE_MISC), sighandler_t under _GNU_SOURCE. */
typedef __sighandler_t sig_t;
#ifdef _GNU_SOURCE
typedef __sighandler_t sighandler_t;
#endif
__sighandler_t signal(int sig, __sighandler_t h);
int raise(int sig);
int kill(int pid, int sig);
int killpg(int pgrp, int sig);
#define SIG_DFL ((__sighandler_t)0)
#define SIG_ERR ((__sighandler_t)-1)
#define SIG_IGN ((__sighandler_t)1)
#define SIGHUP 1
#define SIGINT 2
#define SIGQUIT 3
#define SIGILL 4
#define SIGTRAP 5
#define SIGIOT 6
#define SIGABRT 6
#define SIGBUS 7
#define SIGFPE 8
#define SIGKILL 9
#define SIGUSR1 10
#define SIGSEGV 11
#define SIGUSR2 12
#define SIGPIPE 13
#define SIGALRM 14
#define SIGTERM 15
#define SIGCHLD 17
#define SIGTTIN 21
#define SIGTTOU 22
#define SIGSTOP 19
#define SIGTSTP 20
#define SIGCONT 18
/* The rest of Linux's i386 numbering (asm/signal.h): Abuse's sound.c lists them all. */
#define SIGSTKFLT 16
#define SIGURG 23
#define SIGXCPU 24
#define SIGXFSZ 25
#define SIGVTALRM 26
#define SIGPROF 27
#define SIGWINCH 28
#define SIGIO 29
#define SIGPOLL SIGIO
#define SIGPWR 30
#define SIGSYS 31
// DJGPP's numeric-coprocessor signal, which Quake installs a handler for.
#define SIGNOFP 20

/*
 * sigaction, in glibc's i386 layout -- a program declares one on its stack and reads back what it
 * saved, so the SIZE and the field ORDER are the contract, not the semantics. Quake II's rw_x11.c
 * does exactly that: sigaction(SIGINT, 0, &sa) to fetch, then sets sa_handler and installs it, so
 * that Ctrl-C turns keyboard auto-repeat back on before the process dies.
 *
 * Alone, a program is sent no signal: what is installed is remembered and never called. As a process of a
 * kernel that delivers them, src/env/signals.js runs the handlers.
 */
typedef unsigned long sigset_t[32];
/*
 * What an SA_SIGINFO handler is given: glibc's 128 bytes, the three fields every kind of signal fills first. Its
 * handler shares sa_handler's place, as glibc lays the union out and names its members by macro (Doom 3's
 * Sys_FPE_handler, installed through sa_sigaction).
 */
union sigval { int sival_int; void *sival_ptr; };
typedef union sigval sigval_t;
typedef struct {
    int si_signo, si_errno, si_code;
    union {
        int __pad[29];
        struct { int si_pid; unsigned int si_uid; union { int si_status; int si_int; void *si_ptr; union sigval si_sigval; } __third; } __sent;
        void *si_addr;
        struct { long si_band; int si_fd; } __poll;
    } __sifields;
} siginfo_t;
#define si_pid __sifields.__sent.si_pid
#define si_uid __sifields.__sent.si_uid
#define si_status __sifields.__sent.__third.si_status
#define si_value __sifields.__sent.__third.si_sigval
#define si_int __sifields.__sent.__third.si_int
#define si_ptr __sifields.__sent.__third.si_ptr
#define si_addr __sifields.si_addr
#define si_band __sifields.__poll.si_band
#define si_fd __sifields.__poll.si_fd
struct sigaction {
    union { __sighandler_t sa_handler; void (*sa_sigaction)(int, siginfo_t *, void *); } __sigaction_handler;
    sigset_t sa_mask;
    int sa_flags;
    void (*sa_restorer)(void);
};
#define sa_handler __sigaction_handler.sa_handler
#define sa_sigaction __sigaction_handler.sa_sigaction
/* The sa_flags a program sets. Linux i386 values, the ABI PRISM targets. */
#define SA_NOCLDSTOP 0x00000001
#define SA_NOCLDWAIT 0x00000002
#define SA_SIGINFO   0x00000004
#define SA_RESTART   0x10000000
#define SA_NODEFER   0x40000000
#define SA_RESETHAND 0x80000000
#define SA_ONSTACK   0x08000000
int sigaction(int sig, const struct sigaction *act, struct sigaction *old);
int sigemptyset(sigset_t *set);
int sigfillset(sigset_t *set);
int sigaddset(sigset_t *set, int sig);
int sigdelset(sigset_t *set, int sig);
int sigismember(const sigset_t *set, int sig);
int sigpending(sigset_t *set);
int sigsuspend(const sigset_t *mask);
#define SIG_BLOCK 0
#define SIG_UNBLOCK 1
#define SIG_SETMASK 2
int sigprocmask(int how, const sigset_t *set, sigset_t *old);
#endif
`,
  'ctype.h': CTYPE,
  'sys/types.h': SYS_TYPES,
  'sys/uio.h': SYS_UIO,
  /* glibc's stack traces: no frame is known here, the answer glibc gives when it can find none. */
  'execinfo.h': `
#ifndef _EXECINFO_H
#define _EXECINFO_H
static inline int backtrace(void **buffer, int size) { (void)buffer; (void)size; return 0; }
static inline char **backtrace_symbols(void *const *buffer, int size) { (void)buffer; (void)size; return (char **)0; }
static inline void backtrace_symbols_fd(void *const *buffer, int size, int fd) { (void)buffer; (void)size; (void)fd; }
#endif
`,
  /*
   * getopt's DECLARATIONS. Its definitions are C, in src/env/getopt.js, supplied by the `getopt`
   * environment -- externs here rather than tentative definitions like errno, because there really
   * is a translation unit that defines them, and two definitions would be one too many.
   */
  'getopt.h': `
#ifndef _PRISM_GETOPT_H
#define _PRISM_GETOPT_H
extern char *optarg;
extern int optind, opterr, optopt;
int getopt(int argc, char * const argv[], const char *optstring);
#endif
`,
  'sys/stat.h': SYS_STAT,
  'sys/mman.h': SYS_MMAN,
  /*
   * statfs, in glibc i386's layout (64 bytes; measured in the oracle container). There is no disk
   * behind the files, so there is no free space to report: statfs fails with ENOSYS and a caller
   * says it does not know (Blender's file browser shows no free-space figure).
   */
  'sys/vfs.h': `
#ifndef _PRISM_SYS_VFS_H
#define _PRISM_SYS_VFS_H
typedef struct { int __val[2]; } fsid_t;
struct statfs {
    long f_type, f_bsize;
    unsigned long f_blocks, f_bfree, f_bavail, f_files, f_ffree;
    fsid_t f_fsid;
    long f_namelen, f_frsize, f_flags, f_spare[4];
};
int statfs(const char *path, struct statfs *buf);
int fstatfs(int fd, struct statfs *buf);
#endif
`,
  'sys/statfs.h': '#include <sys/vfs.h>\n',
  // statvfs, glibc i386's layout (72 bytes); it fails with ENOSYS for the reason statfs does.
  'sys/statvfs.h': `
#ifndef _PRISM_SYS_STATVFS_H
#define _PRISM_SYS_STATVFS_H
struct statvfs {
    unsigned long f_bsize, f_frsize, f_blocks, f_bfree, f_bavail, f_files, f_ffree, f_favail;
    unsigned long f_fsid; int __f_unused; unsigned long f_flag, f_namemax; int __f_spare[6];
};
#define ST_RDONLY 1
#define ST_NOSUID 2
int statvfs(const char *path, struct statvfs *buf);
int fstatvfs(int fd, struct statvfs *buf);
#endif
`,
  /*
   * <curl/curl.h>: the part of libcurl 7.88.1's easy interface src/env/curl.c implements -- a host with
   * no network, where every transfer fails to resolve its host. Numbers as that release has them.
   */
  'curl/curl.h': `
#ifndef _PRISM_CURL_H
#define _PRISM_CURL_H
#include <stddef.h>
#define LIBCURL_VERSION "7.88.1"
#define LIBCURL_VERSION_NUM 0x075801
typedef void CURL;
typedef long long curl_off_t;
typedef enum {
  CURLE_OK = 0, CURLE_UNSUPPORTED_PROTOCOL = 1, CURLE_FAILED_INIT = 2, CURLE_URL_MALFORMAT = 3,
  CURLE_NOT_BUILT_IN = 4, CURLE_COULDNT_RESOLVE_PROXY = 5, CURLE_COULDNT_RESOLVE_HOST = 6, CURLE_COULDNT_CONNECT = 7, CURLE_OUT_OF_MEMORY = 27,
  CURLE_BAD_FUNCTION_ARGUMENT = 43
} CURLcode;
typedef enum {
  CURLOPT_WRITEDATA = 10001, CURLOPT_URL = 10002, CURLOPT_ERRORBUFFER = 10010, CURLOPT_POSTFIELDS = 10015, CURLOPT_HTTPHEADER = 10023,
  CURLOPT_HTTPPOST = 10024, CURLOPT_INTERFACE = 10062, CURLOPT_CAINFO = 10065, CURLOPT_MIMEPOST = 10269,
  CURLOPT_WRITEFUNCTION = 20011, CURLOPT_FAILONERROR = 45
} CURLoption;
#define CURLINFO_STRING 0x100000
#define CURLINFO_LONG 0x200000
#define CURLINFO_DOUBLE 0x300000
#define CURLINFO_SLIST 0x400000
#define CURLINFO_PTR 0x400000
#define CURLINFO_SOCKET 0x500000
#define CURLINFO_OFF_T 0x600000
#define CURLINFO_TYPEMASK 0xf00000
typedef enum { CURLINFO_RESPONSE_CODE = CURLINFO_LONG + 2 } CURLINFO;
#define CURL_ERROR_SIZE 256
#define CURL_ZERO_TERMINATED ((size_t)-1)
#define CURL_GLOBAL_ALL 3
#define CURL_GLOBAL_DEFAULT CURL_GLOBAL_ALL
struct curl_slist { char *data; struct curl_slist *next; };
typedef struct curl_mime curl_mime;
typedef struct curl_mimepart curl_mimepart;
CURLcode curl_global_init(long flags);
void curl_global_cleanup(void);
CURL *curl_easy_init(void);
void curl_easy_cleanup(CURL *curl);
void curl_easy_reset(CURL *curl);
CURLcode curl_easy_setopt(CURL *curl, CURLoption option, ...);
CURLcode curl_easy_perform(CURL *curl);
CURLcode curl_easy_getinfo(CURL *curl, CURLINFO info, ...);
const char *curl_easy_strerror(CURLcode code);
struct curl_slist *curl_slist_append(struct curl_slist *list, const char *data);
void curl_slist_free_all(struct curl_slist *list);
curl_mime *curl_mime_init(CURL *easy);
curl_mimepart *curl_mime_addpart(curl_mime *mime);
CURLcode curl_mime_name(curl_mimepart *part, const char *name);
CURLcode curl_mime_data(curl_mimepart *part, const char *data, size_t datasize);
void curl_mime_free(curl_mime *mime);
#endif
`,
  // <iconv.h>, glibc's prototypes (no const on the input pointer: FreeCiv's configure finds ICONV_CONST empty).
  'iconv.h': `
#ifndef _PRISM_ICONV_H
#define _PRISM_ICONV_H
#include <stddef.h>
typedef void *iconv_t;
iconv_t iconv_open(const char *tocode, const char *fromcode);
size_t iconv(iconv_t cd, char **inbuf, size_t *inbytesleft, char **outbuf, size_t *outbytesleft);
int iconv_close(iconv_t cd);
#endif
`,
  // <sys/random.h> (glibc 2.25): the host's cryptographic source.
  'sys/random.h': `
#ifndef _PRISM_SYS_RANDOM_H
#define _PRISM_SYS_RANDOM_H
#include <stddef.h>
#include <sys/types.h>
#define GRND_NONBLOCK 0x01
#define GRND_RANDOM 0x02
ssize_t getrandom(void *buf, size_t len, unsigned int flags);
int getentropy(void *buf, size_t len);
#endif
`,
  // <langinfo.h>: the C locale's answers. CODESET is glibc's item number, and its value glibc's name for ASCII.
  'langinfo.h': `
#ifndef _PRISM_LANGINFO_H
#define _PRISM_LANGINFO_H
typedef int nl_item;
/* glibc's items, (category << 16) | index, as its langinfo.h numbers them on i386. */
#define CODESET 14
#define RADIXCHAR 0x10000
#define THOUSEP 0x10001
#define ABDAY_1 0x20000
#define ABDAY_2 0x20001
#define ABDAY_3 0x20002
#define ABDAY_4 0x20003
#define ABDAY_5 0x20004
#define ABDAY_6 0x20005
#define ABDAY_7 0x20006
#define DAY_1 0x20007
#define DAY_2 0x20008
#define DAY_3 0x20009
#define DAY_4 0x2000a
#define DAY_5 0x2000b
#define DAY_6 0x2000c
#define DAY_7 0x2000d
#define ABMON_1 0x2000e
#define ABMON_2 0x2000f
#define ABMON_3 0x20010
#define ABMON_4 0x20011
#define ABMON_5 0x20012
#define ABMON_6 0x20013
#define ABMON_7 0x20014
#define ABMON_8 0x20015
#define ABMON_9 0x20016
#define ABMON_10 0x20017
#define ABMON_11 0x20018
#define ABMON_12 0x20019
#define MON_1 0x2001a
#define MON_2 0x2001b
#define MON_3 0x2001c
#define MON_4 0x2001d
#define MON_5 0x2001e
#define MON_6 0x2001f
#define MON_7 0x20020
#define MON_8 0x20021
#define MON_9 0x20022
#define MON_10 0x20023
#define MON_11 0x20024
#define MON_12 0x20025
#define AM_STR 0x20026
#define PM_STR 0x20027
#define D_T_FMT 0x20028
#define D_FMT 0x20029
#define T_FMT 0x2002a
#define T_FMT_AMPM 0x2002b
#define ERA 0x2002c
#define ERA_D_FMT 0x2002e
#define ALT_DIGITS 0x2002f
#define ERA_D_T_FMT 0x20030
#define ERA_T_FMT 0x20031
#define CRNCYSTR 0x4000f
#define YESEXPR 0x50000
#define NOEXPR 0x50001
#define YESSTR 0x50002
#define NOSTR 0x50003
char *nl_langinfo(nl_item item);
#endif
`,
  // BSD's exit statuses (sysexits.h), the values every system gives them.
  'sysexits.h': `
#ifndef _PRISM_SYSEXITS_H
#define _PRISM_SYSEXITS_H
#define EX_OK 0
#define EX__BASE 64
#define EX_USAGE 64
#define EX_DATAERR 65
#define EX_NOINPUT 66
#define EX_NOUSER 67
#define EX_NOHOST 68
#define EX_UNAVAILABLE 69
#define EX_SOFTWARE 70
#define EX_OSERR 71
#define EX_OSFILE 72
#define EX_CANTCREAT 73
#define EX_IOERR 74
#define EX_TEMPFAIL 75
#define EX_PROTOCOL 76
#define EX_NOPERM 77
#define EX_CONFIG 78
#define EX__MAX 78
#endif
`,
  // glibc's device-number split, for the 32 bits a dev_t has here (makedev(8,1) is 2049, as glibc's).
  'sys/sysmacros.h': `
#ifndef _PRISM_SYS_SYSMACROS_H
#define _PRISM_SYS_SYSMACROS_H
#define major(d) ((unsigned int)(((d) >> 8) & 0xfff))
#define minor(d) ((unsigned int)(((d) & 0xff) | (((d) >> 12) & 0xfff00)))
#define makedev(ma, mi) ((dev_t)((((ma) & 0xfff) << 8) | ((mi) & 0xff) | (((mi) & 0xfff00) << 12)))
#endif
`,
  // Pseudo-terminals: there is no terminal driver to make a pair, so both fail with ENOSYS.
  'pty.h': `
#ifndef _PRISM_PTY_H
#define _PRISM_PTY_H
#include <sys/types.h>
struct termios; struct winsize;
int openpty(int *amaster, int *aslave, char *name, const struct termios *termp, const struct winsize *winp);
int forkpty(int *amaster, char *name, const struct termios *termp, const struct winsize *winp);
#endif
`,
  // Magnetic tape ioctls. There is no tape drive; a program that only includes it (Blender's storage.c) compiles.
  'sys/mtio.h': '#ifndef _PRISM_SYS_MTIO_H\n#define _PRISM_SYS_MTIO_H\n#endif\n',
  // times() counts in sysconf(_SC_CLK_TCK) ticks, 100 a second as on Linux i386.
  'sys/times.h': `
#ifndef _PRISM_SYS_TIMES_H
#define _PRISM_SYS_TIMES_H
#include <time.h>
struct tms { clock_t tms_utime; clock_t tms_stime; clock_t tms_cutime; clock_t tms_cstime; };
clock_t times(struct tms *buf);
#endif
`,
  /*
   * fnmatch's DECLARATIONS; its definition is C, in src/env/fnmatch.js, supplied by the `fnmatch`
   * environment as getopt's is. glibc's flag values, which are not BSD's (PATHNAME and NOESCAPE
   * trade places).
   */
  'fnmatch.h': `
#ifndef _PRISM_FNMATCH_H
#define _PRISM_FNMATCH_H
#define FNM_PATHNAME 1
#define FNM_NOESCAPE 2
#define FNM_PERIOD 4
#define FNM_NOMATCH 1
int fnmatch(const char *pattern, const char *string, int flags);
#endif
`,
  'sys/ioctl.h': SYS_IOCTL,
  'sys/io.h': SYS_IO,
  'linux/kd.h': LINUX_KD,
  'libintl.h': LIBINTL_H,
  /* POSIX's home for select and fd_set, which PRISM keeps in <sys/types.h> and <sys/time.h> as glibc reaches them */
  'sys/select.h': '#include <sys/types.h>\n#include <sys/time.h>\n',
  'netinet/tcp.h': '#ifndef _PRISM_NETINET_TCP_H\n#define _PRISM_NETINET_TCP_H\n#define TCP_NODELAY 1\n#define TCP_MAXSEG 2\n#endif\n',
  /*
   * <net/if.h>: an interface request and the list SIOCGIFCONF fills, in glibc's i386 layout (32 bytes a request:
   * the name, then a 16-byte union), and the IFF_ flags. Doom 3's posix_net.cpp lists its interfaces through it.
   */
  'net/if.h': `
#ifndef _PRISM_NET_IF_H
#define _PRISM_NET_IF_H
#include <sys/socket.h>
#define IFNAMSIZ 16
#define IF_NAMESIZE 16
#define IFF_UP 0x1
#define IFF_BROADCAST 0x2
#define IFF_DEBUG 0x4
#define IFF_LOOPBACK 0x8
#define IFF_POINTOPOINT 0x10
#define IFF_RUNNING 0x40
#define IFF_NOARP 0x80
#define IFF_PROMISC 0x100
#define IFF_MULTICAST 0x1000
struct ifreq {
    char ifr_name[IFNAMSIZ];
    union { struct sockaddr ifru_addr, ifru_dstaddr, ifru_broadaddr, ifru_netmask, ifru_hwaddr; short ifru_flags; int ifru_ivalue; int ifru_mtu; char ifru_slave[IFNAMSIZ]; char *ifru_data; } ifr_ifru;
};
#define ifr_addr ifr_ifru.ifru_addr
#define ifr_dstaddr ifr_ifru.ifru_dstaddr
#define ifr_broadaddr ifr_ifru.ifru_broadaddr
#define ifr_netmask ifr_ifru.ifru_netmask
#define ifr_hwaddr ifr_ifru.ifru_hwaddr
#define ifr_flags ifr_ifru.ifru_flags
#define ifr_ifindex ifr_ifru.ifru_ivalue
#define ifr_metric ifr_ifru.ifru_ivalue
#define ifr_mtu ifr_ifru.ifru_mtu
#define ifr_data ifr_ifru.ifru_data
struct ifconf {
    int ifc_len;
    union { char *ifcu_buf; struct ifreq *ifcu_req; } ifc_ifcu;
};
#define ifc_buf ifc_ifcu.ifcu_buf
#define ifc_req ifc_ifcu.ifcu_req
unsigned int if_nametoindex(const char *name);
char *if_indextoname(unsigned int index, char *name);
#endif
`,
  'pc.h': PCH,
  // The DOS/DJGPP set, so MAME's own src/msdos/msdos.c compiles as its makefile intends.
  ...DJGPP_HEADERS,
  /*
   * Watcom's set, for Raven's Heretic and Hexen. `dos.h` comes LAST on purpose: DJGPP's is only
   * `pc.h` plus `delay`, and Watcom's is a superset of it -- union REGS, int386, the vector table.
   * One dos.h that satisfies both beats two that cannot coexist under one name.
   */
  ...WATCOM_HEADERS,
  /*
   * SDL2's headers are NOT here any more. They travel with the `sdl2` environment instead
   * (src/env/registry.js), because one global table cannot serve two versions of a library: spread
   * here, they went to EVERY target, so a build compiled against SDL 1.2 asked for "SDL.h", received
   * SDL2's, and died on `SDLKey key;` -- a type SDL2 renamed to SDL_Keycode. What a target names in
   * its `env` list is now what decides which library's declarations it sees.
   */

  // svgalib, for Quake's Linux console driver. See src/env/headers-svgalib.js.
  ...SVGALIB_HEADERS,
  'dos.h': WATCOM_DOS_H,
  'i86.h': WATCOM_I86_H,
  'errno.h': ERRNO,
  'fcntl.h': FCNTL,
  'unistd.h': UNISTD,
  // glibc's i386 numbers, for syscall() (unistd.h): the one PRISM's kernel answers through it
  'sys/syscall.h': '#ifndef _PRISM_SYS_SYSCALL_H\n#define _PRISM_SYS_SYSCALL_H\n#define SYS_gettid 224\n#define __NR_gettid 224\n#endif\n',
  'termios.h': "#ifndef _PRISM_TERMIOS_H\n#define _PRISM_TERMIOS_H\n/* glibc's i386 layout (60 bytes). There is no terminal here: isatty() says so, and tcgetattr and\n   tcsetattr fail with ENOTTY, which is what they do on a descriptor that is not one. */\ntypedef unsigned char cc_t;\ntypedef unsigned int speed_t;\ntypedef unsigned int tcflag_t;\n#define NCCS 32\nstruct termios {\n    tcflag_t c_iflag, c_oflag, c_cflag, c_lflag;\n    cc_t c_line;\n    cc_t c_cc[NCCS];\n    speed_t c_ispeed, c_ospeed;\n};\n#define VINTR 0\n#define VQUIT 1\n#define VERASE 2\n#define VKILL 3\n#define VEOF 4\n#define VTIME 5\n#define VMIN 6\n#define ISIG 0000001\n#define ICANON 0000002\n#define ECHO 0000010\n#define INPCK 0000020\n#define ISTRIP 0000040\n#define TCSANOW 0\n#define TCSADRAIN 1\n#define TCSAFLUSH 2\n#define B0 0000000\n#define B50 0000001\n#define B75 0000002\n#define B110 0000003\n#define B134 0000004\n#define B150 0000005\n#define B200 0000006\n#define B300 0000007\n#define B600 0000010\n#define B1200 0000011\n#define B1800 0000012\n#define B2400 0000013\n#define B4800 0000014\n#define B9600 0000015\n#define B19200 0000016\n#define B38400 0000017\n#define B57600 0010001\n#define B115200 0010002\n#define B230400 0010003\n#define B460800 0010004\n#define CSIZE 0000060\n#define CS5 0000000\n#define CS6 0000020\n#define CS7 0000040\n#define CS8 0000060\n#define CSTOPB 0000100\n#define CREAD 0000200\n#define PARENB 0000400\n#define PARODD 0001000\n#define HUPCL 0002000\n#define CLOCAL 0004000\n#define CRTSCTS 020000000000\n#define CMSPAR 010000000000\n#define IGNBRK 0000001\n#define BRKINT 0000002\n#define IGNPAR 0000004\n#define PARMRK 0000010\n#define INLCR 0000100\n#define IGNCR 0000200\n#define ICRNL 0000400\n#define IXON 0002000\n#define IXANY 0004000\n#define IXOFF 0010000\n#define OPOST 0000001\n#define ONLCR 0000004\n#define ECHOE 0000020\n#define ECHOK 0000040\n#define ECHONL 0000100\n#define NOFLSH 0000200\n#define TOSTOP 0000400\n#define IEXTEN 0100000\n#define VSTART 8\n#define VSTOP 9\n#define VSUSP 10\n#define VEOL 11\n#define TCIFLUSH 0\n#define TCOFLUSH 1\n#define TCOOFF 0\n#define TCOON 1\n#define TCIOFF 2\n#define TCION 3\n#define TCIOFLUSH 2\nspeed_t cfgetispeed(const struct termios *t);\nspeed_t cfgetospeed(const struct termios *t);\nint cfsetispeed(struct termios *t, speed_t s);\nint cfsetospeed(struct termios *t, speed_t s);\nint tcflow(int fd, int action);\nint tcsendbreak(int fd, int duration);\nint tcflush(int fd, int queue);\nint tcdrain(int fd);\nint tcgetattr(int fd, struct termios *t);\nint tcsetattr(int fd, int when, const struct termios *t);\n#endif\n",
  'pwd.h': "#ifndef _PRISM_PWD_H\n#define _PRISM_PWD_H\n#include <sys/types.h>\n/* glibc's i386 layout (28 bytes). One user: $USER, home $HOME, uid 0 (src/env/stdio.js). */\nstruct passwd {\n    char *pw_name; char *pw_passwd; uid_t pw_uid; gid_t pw_gid;\n    char *pw_gecos; char *pw_dir; char *pw_shell;\n};\nstruct passwd *getpwuid(uid_t uid);\nint getpwuid_r(uid_t uid, struct passwd *pw, char *buf, size_t size, struct passwd **result);\nint getpwnam_r(const char *name, struct passwd *pw, char *buf, size_t size, struct passwd **result);\nstruct passwd *getpwnam(const char *name);\nstruct passwd *getpwent(void);\nvoid setpwent(void);\nvoid endpwent(void);\n#endif\n",
  // The kernel's CD-ROM ioctl ABI, i386 (struct cdrom_mcn 14 bytes, cdrom_read 12), as much as
  // DOSBox's cdrom_ioctl_linux.cpp uses. No /dev/cdrom exists here: its open fails first.
  // glibc i386's values. One process runs here: a priority asked for is granted and changes nothing,
  // a limit reads as none (DOSBox's priority= setting calls setpriority).
  'sys/resource.h': "#ifndef _PRISM_SYS_RESOURCE_H\n#define _PRISM_SYS_RESOURCE_H\n#define PRIO_MIN (-20)\n#define PRIO_MAX 20\n#define PRIO_PROCESS 0\n#define PRIO_PGRP 1\n#define PRIO_USER 2\ntypedef unsigned long rlim_t;\n#define RLIM_INFINITY ((rlim_t)-1)\nstruct rlimit { rlim_t rlim_cur; rlim_t rlim_max; };\n#define RLIMIT_CPU 0\n#define RLIMIT_FSIZE 1\n#define RLIMIT_DATA 2\n#define RLIMIT_STACK 3\n#define RLIMIT_CORE 4\n#define RLIMIT_NOFILE 7\n#define RLIMIT_RSS 5\n#define RLIMIT_NPROC 6\n#define RLIMIT_MEMLOCK 8\n#define RLIM_NLIMITS 16\n#define RLIMIT_AS 9\nint getpriority(int which, unsigned int who);\nint setpriority(int which, unsigned int who, int prio);\nint getrlimit(int resource, struct rlimit *rlim);\nint setrlimit(int resource, const struct rlimit *rlim);\n#include <sys/time.h>\n/* glibc i386's layout, 72 bytes */\nstruct rusage { struct timeval ru_utime, ru_stime; long ru_maxrss, ru_ixrss, ru_idrss, ru_isrss, ru_minflt, ru_majflt, ru_nswap, ru_inblock, ru_oublock, ru_msgsnd, ru_msgrcv, ru_nsignals, ru_nvcsw, ru_nivcsw; };\n#define RUSAGE_SELF 0\n#define RUSAGE_CHILDREN (-1)\nint getrusage(int who, struct rusage *usage);\n#endif\n",
  'linux/cdrom.h': "#ifndef _PRISM_LINUX_CDROM_H\n#define _PRISM_LINUX_CDROM_H\n#define CD_FRAMESIZE 2048\n#define CD_FRAMESIZE_RAW 2352\n#define CDROM_GET_MCN 0x5311\n#define CDROMREADRAW 0x5314\nstruct cdrom_mcn { unsigned char medium_catalog_number[14]; };\nstruct cdrom_read { int cdread_lba; char *cdread_bufaddr; int cdread_buflen; };\n#endif\n",
  'linux/joystick.h': "#ifndef _PRISM_LINUX_JOYSTICK_H\n#define _PRISM_LINUX_JOYSTICK_H\n/* The kernel's joystick ABI (8-byte event). No /dev/js* exists here, so a program finds no joystick. */\nstruct js_event { unsigned int time; short value; unsigned char type; unsigned char number; };\n#define JS_EVENT_BUTTON 0x01\n#define JS_EVENT_AXIS 0x02\n#define JS_VERSION 0x020100\n#define JS_EVENT_INIT 0x80\n#define JSIOCGVERSION 0x80046a01\n#define JSIOCGAXES 0x80016a11\n#define JSIOCGBUTTONS 0x80016a12\n#define JSIOCGNAME(len) (0x80006a13 | ((len) << 16))\nstruct js_corr { int coef[8]; short prec; unsigned short type; };\n#define JS_CORR_NONE 0x00\n#define JS_CORR_BROKEN 0x01\n#define JSIOCSCORR 0x40246a21\n#define JSIOCGCORR 0x80246a22\n#endif\n",
  'dirent.h': DIRENT,
  'endian.h': "#ifndef _PRISM_ENDIAN_H\n#define _PRISM_ENDIAN_H\n#define __LITTLE_ENDIAN 1234\n#define __BIG_ENDIAN 4321\n#define __PDP_ENDIAN 3412\n#define __BYTE_ORDER __LITTLE_ENDIAN\n#define __FLOAT_WORD_ORDER __BYTE_ORDER\n#define LITTLE_ENDIAN __LITTLE_ENDIAN\n#define BIG_ENDIAN __BIG_ENDIAN\n#define PDP_ENDIAN __PDP_ENDIAN\n#define BYTE_ORDER __BYTE_ORDER\nstatic __inline unsigned short __prism_swap16(unsigned short x) { unsigned short r = 0; int i; for (i = 0; i < 2; i++) { r = (unsigned short)(r << 8 | (x & 255)); x >>= 8; } return r; }\nstatic __inline unsigned int __prism_swap32(unsigned int x) { unsigned int r = 0; int i; for (i = 0; i < 4; i++) { r = (unsigned int)(r << 8 | (x & 255)); x >>= 8; } return r; }\nstatic __inline unsigned long long __prism_swap64(unsigned long long x) { unsigned long long r = 0; int i; for (i = 0; i < 8; i++) { r = (unsigned long long)(r << 8 | (x & 255)); x >>= 8; } return r; }\n#define htobe16(x) __prism_swap16(x)\n#define be16toh(x) __prism_swap16(x)\n#define htole16(x) ((unsigned short)(x))\n#define le16toh(x) ((unsigned short)(x))\n#define htobe32(x) __prism_swap32(x)\n#define be32toh(x) __prism_swap32(x)\n#define htole32(x) ((unsigned int)(x))\n#define le32toh(x) ((unsigned int)(x))\n#define htobe64(x) __prism_swap64(x)\n#define be64toh(x) __prism_swap64(x)\n#define htole64(x) ((unsigned long long)(x))\n#define le64toh(x) ((unsigned long long)(x))\n#endif\n",
  'sys/param.h': "#ifndef _PRISM_SYS_PARAM_H\n#define _PRISM_SYS_PARAM_H\n#include <limits.h>\n#ifndef MAXPATHLEN\n#define MAXPATHLEN 4096\n#endif\n#define MAXHOSTNAMELEN 64\n#ifndef MIN\n#define MIN(a,b) (((a)<(b))?(a):(b))\n#define MAX(a,b) (((a)>(b))?(a):(b))\n#endif\n#endif\n",
  'sys/file.h': "#ifndef _PRISM_SYS_FILE_H\n#define _PRISM_SYS_FILE_H\n#include <fcntl.h>\n#define LOCK_SH 1\n#define LOCK_EX 2\n#define LOCK_NB 4\n#define LOCK_UN 8\n/* one process, so a lock is never contended: every flock succeeds */\nint flock(int fd, int op);\n#endif\n",
  // ftime, the old millisecond clock (glibc i386: 12 bytes), read from the same clock gettimeofday reads
  'sys/timeb.h': "#ifndef _PRISM_SYS_TIMEB_H\n#define _PRISM_SYS_TIMEB_H\n#include <time.h>\nstruct timeb { time_t time; unsigned short millitm; short timezone; short dstflag; };\nint ftime(struct timeb *tp);\n#endif\n",
  'sys/wait.h': "#ifndef _PRISM_SYS_WAIT_H\n#define _PRISM_SYS_WAIT_H\n/* glibc's encoding of a wait status. There are no child processes: waitpid fails with ECHILD. */\n#define WNOHANG 1\n#define WUNTRACED 2\n#define WEXITSTATUS(s) (((s) & 0xff00) >> 8)\n#define WTERMSIG(s) ((s) & 0x7f)\n#define WSTOPSIG(s) WEXITSTATUS(s)\n#define WIFEXITED(s) (WTERMSIG(s) == 0)\n#define WIFSIGNALED(s) (((signed char)(((s) & 0x7f) + 1) >> 1) > 0)\n#define WIFSTOPPED(s) (((s) & 0xff) == 0x7f)\nint wait(int *status);\nint waitpid(int pid, int *status, int options);\nstruct rusage;\nint wait3(int *status, int options, struct rusage *usage);\nint wait4(int pid, int *status, int options, struct rusage *usage);\n#endif\n",
  'utime.h': "#ifndef _PRISM_UTIME_H\n#define _PRISM_UTIME_H\nstruct utimbuf { long actime; long modtime; };\nint utime(const char *path, const struct utimbuf *times);\n#endif\n",
  'sys/utsname.h': "#ifndef _PRISM_SYS_UTSNAME_H\n#define _PRISM_SYS_UTSNAME_H\n/* glibc's layout: six 65-byte fields. */\nstruct utsname { char sysname[65]; char nodename[65]; char release[65]; char version[65]; char machine[65]; char domainname[65]; };\nint uname(struct utsname *u);\n#endif\n",
  'stdalign.h': "#ifndef _PRISM_STDALIGN_H\n#define _PRISM_STDALIGN_H\n#ifndef __cplusplus\n#define alignas _Alignas\n#define alignof _Alignof\n#endif\n#define __alignas_is_defined 1\n#define __alignof_is_defined 1\n#endif\n",
  'grp.h': "#ifndef _PRISM_GRP_H\n#define _PRISM_GRP_H\n/* There is no group database: both lookups find nothing. */\nstruct group { char *gr_name; char *gr_passwd; unsigned int gr_gid; char **gr_mem; };\nstruct group *getgrnam(const char *name);\nstruct group *getgrgid(unsigned int gid);\nvoid endgrent(void);\nvoid setgrent(void);\nstruct group *getgrent(void);\n#endif\n",
  'locale.h': LOCALE_H,
  'fenv.h': FENV,
  'inttypes.h': INTTYPES,
  'wchar.h': WCHAR_H,
  'wctype.h': WCTYPE_H,
  'dlfcn.h': DLFCN,
  'mntent.h': MNTENT,
  'sys/dirent.h': DIRENT,
  'setjmp.h': SETJMP,
  'time.h': TIMEH,
  'stdarg.h': STDARG,
  'stdint.h': STDINT,
  'stdbool.h': STDBOOL,
  'stdatomic.h': STDATOMIC,
  'float.h': FLOATH,
  'stddef.h': STDDEF,
  'stdio.h': STDIO,
  'mmintrin.h': MMINTRIN_H,
  'xmmintrin.h': XMMINTRIN_H,
  'stdlib.h': STDLIB,
  'string.h': STRING,
  // BSD's name for part of the same library; DJGPP and glibc both carry it.
  'strings.h': '#include <string.h>\n',
  // ...and DOS compilers' name for the mem* half of it (Borland's, kept by DJGPP): MAME 0.37b5's
  // m68kmame.c includes it for memset.
  'mem.h': '#include <string.h>\n',
  'math.h': MATH,
  'tgmath.h': TGMATH,
  'limits.h': LIMITS,
  'assert.h': ASSERT,
  // The C++ runtime (CXX_EXCEPTION above); <new.h> is the pre-standard name, its names global as
  // libstdc++'s new.h leaves them.
  'exception': CXX_EXCEPTION,
  'new': CXX_NEW,
  'typeinfo': CXX_TYPEINFO,
  'new.h': '#include <new>\nusing std::bad_alloc;\nusing std::nothrow_t;\nusing std::nothrow;\nusing std::new_handler;\nusing std::set_new_handler;\n',
  // C++'s names for the C library (<cstdio> for <stdio.h>, ...). The names stay global, as glibc's
  // headers leave them; std is declared so that `using namespace std;` compiles. A program that
  // writes std::printf would need the using-declarations, and none in the corpus does yet.
  'cstdio': cxxC('stdio.h'),
  'cstdlib': cxxC('stdlib.h'),
  'cstring': cxxC('string.h'),
  'cmath': CXX_CMATH,
  'ctime': cxxC('time.h'),
  'cerrno': cxxC('errno.h'),
  'cstdarg': cxxC('stdarg.h'),
  'cassert': cxxC('assert.h'),
  'climits': cxxC('limits.h'),
  'cctype': cxxC('ctype.h'),
  'cstddef': cxxC('stddef.h'),
  'cfloat': cxxC('float.h'),
  'csignal': cxxC('signal.h'),
  'cwchar': cxxC('wchar.h'),
  'cwctype': cxxC('wctype.h'),
  'clocale': cxxC('locale.h'),
  'csetjmp': cxxC('setjmp.h'),
  'string': CXX_STRING,
  'sstream': CXX_SSTREAM,
};
