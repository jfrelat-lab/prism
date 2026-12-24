// headers-sdl12.js — SDL 1.2's declarations, for a program compiled against SDL 1.2.
//
// NOT a variant of headers-sdl2.js and not derived from it. The two APIs share a prefix and little
// else, and the places they overlap are the dangerous ones: SDL_Surface and SDL_PixelFormat have
// different fields, SDL_PollEvent hands back a different union, and SDL_KEYDOWN differs in both
// value and layout. That is why these travel on the `sdl12` environment rather than in the global
// header table, and why naming both environments is refused rather than resolved — see
// src/env/registry.js.
//
// WHAT IS DECLARED IS WHAT corpus/jumpnbump-sdl12 ASKS FOR, and the list came from its own source
// rather than from a memory of SDL: 34 functions, 11 types, 17 constants, 19 key symbols. Adding
// the rest of SDL 1.2 before a program needs it is how a shim grows a surface nobody checks.
// corpus/tuxracer-0.61 then asked for more -- SDL_OPENGL and the SDL_GL calls, the rest of the
// keyboard, mouse motion, the resize event, the audio formats, SDL_RWFromFile -- and each of those
// is in the gate's probe too. corpus/scummvm-0.6.1's SDL backend then asked for the audio callback
// (SDL_OpenAudio), the timer, the software blits and fills, CREATED-FROM surfaces, the CD-ROM, the
// joystick and expose events and input grabbing -- read from the real headers in the oracle
// container (/usr/include/SDL) and measured by the same gate.
//
// EVERY LAYOUT AND EVERY VALUE HERE WAS MEASURED against the real headers, with gcc -m32 in the
// oracle container (libsdl1.2-dev), because the program reads surface->pixels and surface->pitch
// directly: an offset that is off by one field is corrupted graphics, not an error. Two of the
// numbers would not have survived being written from memory --
//
//   pitch is Uint16 in SDL 1.2 and int in SDL2. A 32-bit read picks up the padding behind it.
//   SDL_Event's type is Uint8 in SDL 1.2 and Uint32 in SDL2.
//
// The measured reference, which tools/gate-sdl12abi.mjs re-checks:
//
//   SDL_Surface 60   flags 0  format 4  w 8  h 12  pitch 16  pixels 20  clip_rect 32  refcount 56
//   SDL_PixelFormat 40   palette 0  BitsPerPixel 4  BytesPerPixel 5  Rmask 16  colorkey 32  alpha 36
//   SDL_Event 20   type 0  key.state 2  key.keysym 4  key.keysym.sym 8  key.keysym.unicode 16
//                  button.button 2  button.state 3
//   SDL_keysym 16   SDL_Color 4   SDL_Rect 8
//
// The padding members below carry SDL's own field names where the name is public and a neutral one
// where it is an internal detail; either way they exist to place the fields after them, and the
// gate is what says they do.

const SDL_STDINC_12 = `
#ifndef _SDL_stdinc_h
#define _SDL_stdinc_h
/* begin_code.h's calling convention and export markers: nothing on Linux (DOSBox's SDLCALL callbacks) */
#ifndef SDLCALL
#define SDLCALL
#endif
#ifndef DECLSPEC
#define DECLSPEC
#endif
/* SDL 1.2.15's SDL_stdinc.h, as its Linux SDL_config.h has it, brings in the C library: a program may
   use stderr or memcpy with nothing but SDL.h (Chromium B.S.U.'s Image.cpp does). iconv.h is left out. */
#include <sys/types.h>
#include <stdio.h>
#include <stdlib.h>
#include <stddef.h>
#include <stdarg.h>
#include <string.h>
#include <strings.h>
#include <inttypes.h>
#include <ctype.h>
typedef unsigned char Uint8;
typedef signed char Sint8;
typedef unsigned short Uint16;
typedef signed short Sint16;
typedef unsigned int Uint32;
typedef enum { SDL_FALSE = 0, SDL_TRUE = 1 } SDL_bool;
typedef signed int Sint32;
typedef unsigned long long Uint64;
typedef signed long long Sint64;
#define SDL_HAS_64BIT_TYPE 1
/* On Linux these are the C library's own. */
#define SDL_malloc malloc
#define SDL_calloc calloc
#define SDL_realloc realloc
#define SDL_free free
#define SDL_stack_alloc(type, count) (type *)SDL_malloc(sizeof (type) * (count))
#define SDL_stack_free(data) SDL_free(data)
#define SDL_getenv getenv
#define SDL_putenv putenv
#define SDL_qsort qsort
#define SDL_abs abs
#define SDL_min(x, y) (((x) < (y)) ? (x) : (y))
#define SDL_max(x, y) (((x) > (y)) ? (x) : (y))
#define SDL_isdigit(X) isdigit(X)
#define SDL_isspace(X) isspace(X)
#define SDL_toupper(X) toupper(X)
#define SDL_tolower(X) tolower(X)
#define SDL_memset memset
#define SDL_memcpy memcpy
#define SDL_memmove memmove
#define SDL_memcmp memcmp
#define SDL_strlen strlen
#define SDL_strdup strdup
#define SDL_strchr strchr
#define SDL_strrchr strrchr
#define SDL_strstr strstr
#define SDL_strcmp strcmp
#define SDL_strncmp strncmp
#define SDL_strcasecmp strcasecmp
#define SDL_strncasecmp strncasecmp
#define SDL_strtol strtol
#define SDL_strtoul strtoul
#define SDL_strtod strtod
#define SDL_atoi atoi
#define SDL_atof atof
#define SDL_sscanf sscanf
#define SDL_snprintf snprintf
#define SDL_vsnprintf vsnprintf
#endif
`;

const SDL_ENDIAN_12 = `
#ifndef _SDL_endian_h
#define _SDL_endian_h
#include "SDL_stdinc.h"
#define SDL_LIL_ENDIAN 1234
#define SDL_BIG_ENDIAN 4321
/* PRISM's target is i386, and its guests are little-endian by construction. */
#define SDL_BYTEORDER SDL_LIL_ENDIAN
#define SDL_Swap16(x) ((Uint16)(((Uint16)(x) << 8) | ((Uint16)(x) >> 8)))
#define SDL_SwapLE16(x) (x)
#define SDL_SwapLE32(x) (x)
#define SDL_Swap32(x) ((Uint32)(((Uint32)(x) << 24) | (((Uint32)(x) << 8) & 0x00FF0000) | (((Uint32)(x) >> 8) & 0x0000FF00) | ((Uint32)(x) >> 24)))
#define SDL_SwapBE16(x) SDL_Swap16(x)
#define SDL_SwapBE32(x) SDL_Swap32(x)
#define SDL_Swap64(x) (((Uint64)SDL_Swap32((Uint32)(x)) << 32) | SDL_Swap32((Uint32)((Uint64)(x) >> 32)))
#define SDL_SwapLE64(x) (x)
#define SDL_SwapBE64(x) SDL_Swap64(x)
#endif
`;

const SDL_MUTEX_12 = `
#ifndef _SDL_mutex_h
#define _SDL_mutex_h
#include "SDL_stdinc.h"
struct SDL_mutex;
typedef struct SDL_mutex SDL_mutex;
struct SDL_semaphore;
typedef struct SDL_semaphore SDL_sem;
SDL_mutex *SDL_CreateMutex(void);
int SDL_mutexP(SDL_mutex *mutex);
int SDL_mutexV(SDL_mutex *mutex);
void SDL_DestroyMutex(SDL_mutex *mutex);
#define SDL_LockMutex(m) SDL_mutexP(m)
#define SDL_UnlockMutex(m) SDL_mutexV(m)
SDL_sem *SDL_CreateSemaphore(Uint32 initial_value);
void SDL_DestroySemaphore(SDL_sem *sem);
int SDL_SemWait(SDL_sem *sem);
int SDL_SemPost(SDL_sem *sem);
Uint32 SDL_SemValue(SDL_sem *sem);
int SDL_SemTryWait(SDL_sem *sem);
int SDL_SemWaitTimeout(SDL_sem *sem, Uint32 ms);
/* condition variables: a type and its calls (DOSBox keeps one in its sdl state) */
struct SDL_cond;
typedef struct SDL_cond SDL_cond;
SDL_cond *SDL_CreateCond(void);
void SDL_DestroyCond(SDL_cond *cond);
int SDL_CondSignal(SDL_cond *cond);
int SDL_CondBroadcast(SDL_cond *cond);
int SDL_CondWait(SDL_cond *cond, SDL_mutex *mut);
int SDL_CondWaitTimeout(SDL_cond *cond, SDL_mutex *mutex, Uint32 ms);
#define SDL_MUTEX_TIMEDOUT 1
#define SDL_MUTEX_MAXWAIT (~(Uint32)0)
#endif
`;

/*
 * SDL_syswm.h as SDL 1.2 builds it for X11, the platform these programs are built for. The
 * reference runs SDL's dummy video driver, which has no window manager to describe: SDL_GetWMInfo
 * answers 0 there, and here.
 */
const SDL_SYSWM_12 = `
#ifndef _SDL_syswm_h
#define _SDL_syswm_h
#include "SDL.h"
#include <X11/Xlib.h>
typedef enum { SDL_SYSWM_X11 } SDL_SYSWM_TYPE;
struct SDL_SysWMmsg { SDL_version version; SDL_SYSWM_TYPE subsystem; union { XEvent xevent; } event; };
typedef struct SDL_SysWMinfo {
    SDL_version version;
    SDL_SYSWM_TYPE subsystem;
    union {
        struct {
            Display *display;
            Window window;
            void (*lock_func)(void);
            void (*unlock_func)(void);
            Window fswindow;
            Window wmwindow;
            Display *gfxdisplay;
        } x11;
    } info;
} SDL_SysWMinfo;
int SDL_GetWMInfo(SDL_SysWMinfo *info);
#endif
`;

/* SDL_image 1.2, the loading half its programs call: a file (or an RWops) in, a surface out. */
const SDL_IMAGE_12 = `
#ifndef _SDL_IMAGE_H
#define _SDL_IMAGE_H
#include "SDL.h"
SDL_Surface *IMG_Load(const char *file);
SDL_Surface *IMG_Load_RW(SDL_RWops *src, int freesrc);
#define IMG_GetError SDL_GetError
#define IMG_SetError SDL_SetError
#endif
`;

const SDL_THREAD_12 = `
#ifndef _SDL_thread_h
#define _SDL_thread_h
#include "SDL_stdinc.h"
struct SDL_Thread;
typedef struct SDL_Thread SDL_Thread;
SDL_Thread *SDL_CreateThread(int (*fn)(void *), void *data);
Uint32 SDL_ThreadID(void);
void SDL_WaitThread(SDL_Thread *thread, int *status);
void SDL_KillThread(SDL_Thread *thread);
#endif
`;


const SDL_MAIN_12 = `
#ifndef _SDL_H
#define _SDL_H
#include "SDL_stdinc.h"
#include "SDL_endian.h"
#include "SDL_mutex.h"
#include "SDL_thread.h"

#define SDL_INIT_TIMER    0x00000001
#define SDL_INIT_AUDIO    0x00000010
#define SDL_INIT_VIDEO    0x00000020
#define SDL_INIT_CDROM    0x00000100
#define SDL_INIT_JOYSTICK 0x00000200
#define SDL_INIT_NOPARACHUTE 0x00100000
#define SDL_INIT_EVERYTHING 0x0000FFFF

/* A stream of bytes, SDL_rwops.h's structure. Its functions are src/env/sdl12-rwops.js's, linked into a program that
   names one of these but the first and the third; for any other, SDL_RWFromFile's result is a handle to give a loader. */
typedef struct SDL_RWops {
    int (*seek)(struct SDL_RWops *context, int offset, int whence);
    int (*read)(struct SDL_RWops *context, void *ptr, int size, int maxnum);
    int (*write)(struct SDL_RWops *context, const void *ptr, int size, int num);
    int (*close)(struct SDL_RWops *context);
    Uint32 type;
    union {
        struct { int autoclose; FILE *fp; } stdio;
        struct { Uint8 *base; Uint8 *here; Uint8 *stop; } mem;
        struct { void *data1; } unknown;
    } hidden;
} SDL_RWops;
SDL_RWops *SDL_RWFromFile(const char *file, const char *mode);
SDL_RWops *SDL_RWFromFP(FILE *fp, int autoclose);
SDL_RWops *SDL_RWFromMem(void *mem, int size);
SDL_RWops *SDL_RWFromConstMem(const void *mem, int size);
SDL_RWops *SDL_AllocRW(void);
void SDL_FreeRW(SDL_RWops *area);
#define RW_SEEK_SET 0
#define RW_SEEK_CUR 1
#define RW_SEEK_END 2
#define SDL_RWseek(ctx, offset, whence) (ctx)->seek(ctx, offset, whence)
#define SDL_RWtell(ctx) (ctx)->seek(ctx, 0, RW_SEEK_CUR)
#define SDL_RWread(ctx, ptr, size, n) (ctx)->read(ctx, ptr, size, n)
#define SDL_RWwrite(ctx, ptr, size, n) (ctx)->write(ctx, ptr, size, n)
#define SDL_RWclose(ctx) (ctx)->close(ctx)
Uint16 SDL_ReadLE16(SDL_RWops *src);
Uint16 SDL_ReadBE16(SDL_RWops *src);
Uint32 SDL_ReadLE32(SDL_RWops *src);
Uint32 SDL_ReadBE32(SDL_RWops *src);
Uint64 SDL_ReadLE64(SDL_RWops *src);
Uint64 SDL_ReadBE64(SDL_RWops *src);
int SDL_WriteLE16(SDL_RWops *dst, Uint16 value);
int SDL_WriteBE16(SDL_RWops *dst, Uint16 value);
int SDL_WriteLE32(SDL_RWops *dst, Uint32 value);
int SDL_WriteBE32(SDL_RWops *dst, Uint32 value);
int SDL_WriteLE64(SDL_RWops *dst, Uint64 value);
int SDL_WriteBE64(SDL_RWops *dst, Uint64 value);

#define AUDIO_U8     0x0008
#define AUDIO_S8     0x8008
#define AUDIO_U16LSB 0x0010
#define AUDIO_S16LSB 0x8010
#define AUDIO_U16MSB 0x1010
#define AUDIO_S16MSB 0x9010
#define AUDIO_U16    AUDIO_U16LSB
#define AUDIO_S16    AUDIO_S16LSB
#define AUDIO_U16SYS AUDIO_U16LSB
#define AUDIO_S16SYS AUDIO_S16LSB

/* The audio device: SDL calls the callback for each buffer it needs (see SDL_OpenAudio in sdl12.js). */
typedef struct SDL_AudioSpec {
    int freq;
    Uint16 format;
    Uint8 channels;
    Uint8 silence;
    Uint16 samples;
    Uint16 padding;
    Uint32 size;
    void (*callback)(void *userdata, Uint8 *stream, int len);
    void *userdata;
} SDL_AudioSpec;
SDL_AudioSpec *SDL_LoadWAV_RW(SDL_RWops *src, int freesrc, SDL_AudioSpec *spec, Uint8 **audio_buf, Uint32 *audio_len);
#define SDL_LoadWAV(file, spec, audio_buf, audio_len) SDL_LoadWAV_RW(SDL_RWFromFile(file, "rb"), 1, spec, audio_buf, audio_len)
void SDL_FreeWAV(Uint8 *audio_buf);
int SDL_OpenAudio(SDL_AudioSpec *desired, SDL_AudioSpec *obtained);
/* A conversion between two formats, as SDL 1.2 builds it: a list of filters that each change the
   buffer in place and call the next. The filter pointers are PRISM-side markers, not callable C. */
typedef struct SDL_AudioCVT {
    int needed;
    Uint16 src_format;
    Uint16 dst_format;
    double rate_incr;
    Uint8 *buf;
    int len;
    int len_cvt;
    int len_mult;
    double len_ratio;
    void (*filters[10])(struct SDL_AudioCVT *cvt, Uint16 format);
    int filter_index;
} SDL_AudioCVT;
int SDL_BuildAudioCVT(SDL_AudioCVT *cvt, Uint16 src_format, Uint8 src_channels, int src_rate,
                      Uint16 dst_format, Uint8 dst_channels, int dst_rate);
int SDL_ConvertAudio(SDL_AudioCVT *cvt);
#define SDL_MIX_MAXVOLUME 128
void SDL_MixAudio(Uint8 *dst, const Uint8 *src, Uint32 len, int volume);

/* One periodic timer, the old interface: the callback returns the next interval, or 0 to stop. */
typedef Uint32 (*SDL_TimerCallback)(Uint32 interval);
int SDL_SetTimer(Uint32 interval, SDL_TimerCallback callback);

/* Timers of the newer interface (ScummVM 0.10.0's backend): as many as are added, each with a
   parameter; the callback returns the next interval, or 0 to stop. Fired where SDL_SetTimer's is. */
typedef struct _SDL_TimerID *SDL_TimerID;
typedef Uint32 (*SDL_NewTimerCallback)(Uint32 interval, void *param);
SDL_TimerID SDL_AddTimer(Uint32 interval, SDL_NewTimerCallback callback, void *param);
SDL_bool SDL_RemoveTimer(SDL_TimerID t);

/* The version these declarations are, SDL 1.2.15's, and its macros (SDL_version.h). */
#define SDL_MAJOR_VERSION 1
#define SDL_MINOR_VERSION 2
#define SDL_PATCHLEVEL 15
#define SDL_VERSIONNUM(X, Y, Z) ((X)*1000 + (Y)*100 + (Z))
#define SDL_COMPILEDVERSION SDL_VERSIONNUM(SDL_MAJOR_VERSION, SDL_MINOR_VERSION, SDL_PATCHLEVEL)
#define SDL_VERSION_ATLEAST(X, Y, Z) (SDL_COMPILEDVERSION >= SDL_VERSIONNUM(X, Y, Z))
typedef struct SDL_version { Uint8 major; Uint8 minor; Uint8 patch; } SDL_version;
#define SDL_VERSION(X) { (X)->major = SDL_MAJOR_VERSION; (X)->minor = SDL_MINOR_VERSION; (X)->patch = SDL_PATCHLEVEL; }
const SDL_version *SDL_Linked_Version(void);

/* The CD-ROM: there is no drive here, so SDL_CDNumDrives is 0 and SDL_CDOpen fails. */
#define SDL_MAX_TRACKS 99
#define SDL_AUDIO_TRACK 0x00
#define SDL_DATA_TRACK  0x04
typedef enum { CD_TRAYEMPTY, CD_STOPPED, CD_PLAYING, CD_PAUSED, CD_ERROR = -1 } CDstatus;
#define CD_INDRIVE(status) ((int)(status) > 0)
typedef struct SDL_CDtrack {
    Uint8 id;
    Uint8 type;
    Uint16 unused;
    Uint32 length;
    Uint32 offset;
} SDL_CDtrack;
typedef struct SDL_CD {
    int id;
    CDstatus status;
    int numtracks;
    int cur_track;
    int cur_frame;
    SDL_CDtrack track[SDL_MAX_TRACKS + 1];
} SDL_CD;
#define CD_FPS 75
/* minutes:seconds:frames and a frame count, both ways (DOSBox's MSCDEX and its CD images) */
#define MSF_TO_FRAMES(M, S, F) ((M) * 60 * CD_FPS + (S) * CD_FPS + (F))
#define FRAMES_TO_MSF(f, M, S, F) { int __v = (f); *(F) = __v % CD_FPS; __v /= CD_FPS; *(S) = __v % 60; __v /= 60; *(M) = __v; }
int SDL_CDNumDrives(void);
const char *SDL_CDName(int drive);
SDL_CD *SDL_CDOpen(int drive);
CDstatus SDL_CDStatus(SDL_CD *cdrom);
int SDL_CDPlayTracks(SDL_CD *cdrom, int start_track, int start_frame, int ntracks, int nframes);
int SDL_CDPlay(SDL_CD *cdrom, int start, int length);
int SDL_CDPause(SDL_CD *cdrom);
int SDL_CDResume(SDL_CD *cdrom);
int SDL_CDStop(SDL_CD *cdrom);
int SDL_CDEject(SDL_CD *cdrom);
void SDL_CDClose(SDL_CD *cdrom);

int SDL_Init(Uint32 flags);
int SDL_InitSubSystem(Uint32 flags);
void SDL_Quit(void);
void SDL_QuitSubSystem(Uint32 flags);
Uint32 SDL_WasInit(Uint32 flags);
char *SDL_GetError(void);
void SDL_SetError(const char *fmt, ...);
void SDL_ClearError(void);
typedef enum { SDL_ENOMEM, SDL_EFREAD, SDL_EFWRITE, SDL_EFSEEK, SDL_UNSUPPORTED, SDL_LASTERROR } SDL_errorcode;
void SDL_Error(SDL_errorcode code);
#define SDL_OutOfMemory() SDL_Error(SDL_ENOMEM)
/* SDL_cpuinfo.h: none of what it asks about, so that a library takes its C path */
SDL_bool SDL_HasRDTSC(void);
SDL_bool SDL_HasMMX(void);
SDL_bool SDL_HasMMXExt(void);
SDL_bool SDL_Has3DNow(void);
SDL_bool SDL_Has3DNowExt(void);
SDL_bool SDL_HasSSE(void);
SDL_bool SDL_HasSSE2(void);
SDL_bool SDL_HasAltiVec(void);
void SDL_Delay(Uint32 ms);
Uint32 SDL_GetTicks(void);

typedef struct SDL_Rect {
    Sint16 x, y;
    Uint16 w, h;
} SDL_Rect;

typedef struct SDL_Color {
    Uint8 r, g, b, unused;
} SDL_Color;

typedef struct SDL_Palette {
    int ncolors;
    SDL_Color *colors;
} SDL_Palette;

/* 40 bytes. Rmask lands at 16 because the eight loss/shift bytes are followed by two of padding. */
typedef struct SDL_PixelFormat {
    SDL_Palette *palette;
    Uint8 BitsPerPixel;
    Uint8 BytesPerPixel;
    Uint8 Rloss, Gloss, Bloss, Aloss;
    Uint8 Rshift, Gshift, Bshift, Ashift;
    Uint32 Rmask, Gmask, Bmask, Amask;
    Uint32 colorkey;
    Uint8 alpha;
} SDL_PixelFormat;

/*
 * 60 bytes. pitch IS 16-BIT HERE -- SDL2 widened it to int, and reading it as one would take two
 * bytes of padding with it. The members between pixels and clip_rect, and those after it, exist to
 * place what follows; SDL's own names are kept where they are public.
 */
typedef struct SDL_Surface {
    Uint32 flags;
    SDL_PixelFormat *format;
    int w, h;
    Uint16 pitch;
    void *pixels;
    int offset;
    void *hwdata;
    SDL_Rect clip_rect;
    Uint32 unused1;
    Uint32 locked;
    void *map;
    unsigned int format_version;
    int refcount;
} SDL_Surface;

#define SDL_SWSURFACE   0x00000000
#define SDL_HWSURFACE   0x00000001
#define SDL_OPENGL      0x00000002
#define SDL_OPENGLBLIT  0x0000000A
#define SDL_RESIZABLE   0x00000010
#define SDL_NOFRAME     0x00000020
#define SDL_HWPALETTE   0x20000000
#define SDL_ANYFORMAT   0x10000000
#define SDL_DOUBLEBUF   0x40000000
#define SDL_FULLSCREEN  0x80000000
#define SDL_SRCCOLORKEY 0x00001000
#define SDL_RLEACCELOK  0x00002000
#define SDL_RLEACCEL    0x00004000
#define SDL_SRCALPHA    0x00010000
#define SDL_ALPHA_OPAQUE 255
#define SDL_ALPHA_TRANSPARENT 0
/* Per-surface alpha. Recorded; a blit that would blend with it is refused until that blend is held
   to SDL's own (ScummVM's on-screen messages are the one user, and only when shown). */
int SDL_SetAlpha(SDL_Surface *surface, Uint32 flag, Uint8 alpha);
SDL_Surface *SDL_ConvertSurface(SDL_Surface *src, SDL_PixelFormat *fmt, Uint32 flags);

SDL_Surface *SDL_SetVideoMode(int width, int height, int bpp, Uint32 flags);
SDL_Surface *SDL_GetVideoSurface(void);
#define SDL_AllocSurface SDL_CreateRGBSurface
SDL_Surface *SDL_CreateRGBSurface(Uint32 flags, int width, int height, int depth,
                                  Uint32 Rmask, Uint32 Gmask, Uint32 Bmask, Uint32 Amask);
void SDL_FreeSurface(SDL_Surface *surface);
int SDL_LockSurface(SDL_Surface *surface);
void SDL_UnlockSurface(SDL_Surface *surface);
int SDL_Flip(SDL_Surface *screen);
void SDL_UpdateRect(SDL_Surface *screen, Sint32 x, Sint32 y, Uint32 w, Uint32 h);
void SDL_UpdateRects(SDL_Surface *screen, int numrects, SDL_Rect *rects);
int SDL_VideoModeOK(int width, int height, int bpp, Uint32 flags);
SDL_Surface *SDL_CreateRGBSurfaceFrom(void *pixels, int width, int height, int depth, int pitch,
                                      Uint32 Rmask, Uint32 Gmask, Uint32 Bmask, Uint32 Amask);
void SDL_GetRGB(Uint32 pixel, const SDL_PixelFormat * const fmt, Uint8 *r, Uint8 *g, Uint8 *b);
void SDL_GetRGBA(Uint32 pixel, const SDL_PixelFormat * const fmt, Uint8 *r, Uint8 *g, Uint8 *b, Uint8 *a);
int SDL_UpperBlit(SDL_Surface *src, SDL_Rect *srcrect, SDL_Surface *dst, SDL_Rect *dstrect);
#define SDL_BlitSurface SDL_UpperBlit
int SDL_FillRect(SDL_Surface *dst, SDL_Rect *dstrect, Uint32 color);
SDL_Surface *SDL_LoadBMP_RW(SDL_RWops *src, int freesrc);
#define SDL_LoadBMP(file) SDL_LoadBMP_RW(SDL_RWFromFile(file, "rb"), 1)
int SDL_SaveBMP_RW(SDL_Surface *surface, SDL_RWops *dst, int freedst);
#define SDL_SaveBMP(surface, file) SDL_SaveBMP_RW(surface, SDL_RWFromFile(file, "wb"), 1)
typedef enum { SDL_GRAB_QUERY = -1, SDL_GRAB_OFF = 0, SDL_GRAB_ON = 1, SDL_GRAB_FULLSCREEN } SDL_GrabMode;
SDL_GrabMode SDL_WM_GrabInput(SDL_GrabMode mode);
int SDL_SetColors(SDL_Surface *surface, SDL_Color *colors, int firstcolor, int ncolors);
int SDL_SetColorKey(SDL_Surface *surface, Uint32 flag, Uint32 key);
Uint32 SDL_MapRGB(const SDL_PixelFormat *format, Uint8 r, Uint8 g, Uint8 b);
Uint32 SDL_MapRGBA(const SDL_PixelFormat *format, Uint8 r, Uint8 g, Uint8 b, Uint8 a);
int SDL_ShowCursor(int toggle);
void SDL_WM_SetCaption(const char *title, const char *icon);
void SDL_WM_GetCaption(char **title, char **icon);
SDL_Surface *SDL_DisplayFormat(SDL_Surface *surface);
SDL_Surface *SDL_DisplayFormatAlpha(SDL_Surface *surface);
SDL_bool SDL_SetClipRect(SDL_Surface *surface, const SDL_Rect *rect);
void SDL_GetClipRect(SDL_Surface *surface, SDL_Rect *rect);
int SDL_SetGammaRamp(const Uint16 *red, const Uint16 *green, const Uint16 *blue);
int SDL_GetGammaRamp(Uint16 *red, Uint16 *green, Uint16 *blue);
int SDL_SetGamma(float red, float green, float blue);
void SDL_WM_SetIcon(SDL_Surface *icon, Uint8 *mask);
int SDL_WM_ToggleFullScreen(SDL_Surface *surface);
/* There is no window manager to iconify to: 0, as SDL answers where it cannot. */
int SDL_WM_IconifyWindow(void);

#define SDL_ASYNCBLIT   0x00000004
#define SDL_HWACCEL     0x00000100
#define SDL_PREALLOC    0x01000000
#define SDL_MUSTLOCK(surface) (surface->offset || ((surface->flags & (SDL_HWSURFACE | SDL_ASYNCBLIT | SDL_RLEACCEL)) != 0))
/* SDL_SetPalette's flags: the logical palette (what pixels mean), the physical one (what is shown), or both */
#define SDL_LOGPAL 0x01
#define SDL_PHYSPAL 0x02
int SDL_SetPalette(SDL_Surface *surface, int flags, SDL_Color *colors, int firstcolor, int ncolors);
typedef struct SDL_VideoInfo {
    Uint32 hw_available :1;
    Uint32 wm_available :1;
    Uint32 UnusedBits1  :6;
    Uint32 UnusedBits2  :1;
    Uint32 blit_hw      :1;
    Uint32 blit_hw_CC   :1;
    Uint32 blit_hw_A    :1;
    Uint32 blit_sw      :1;
    Uint32 blit_sw_CC   :1;
    Uint32 blit_sw_A    :1;
    Uint32 blit_fill    :1;
    Uint32 UnusedBits3  :16;
    Uint32 video_mem;
    SDL_PixelFormat *vfmt;
    int current_w;
    int current_h;
} SDL_VideoInfo;
const SDL_VideoInfo *SDL_GetVideoInfo(void);
SDL_Rect **SDL_ListModes(SDL_PixelFormat *format, Uint32 flags);
char *SDL_VideoDriverName(char *namebuf, int maxlen);
char *SDL_AudioDriverName(char *namebuf, int maxlen);
int SDL_GL_LoadLibrary(const char *path);
/* YUV overlays: there is no overlay hardware here, so SDL_CreateYUVOverlay answers NULL. */
#define SDL_YV12_OVERLAY 0x32315659
#define SDL_IYUV_OVERLAY 0x56555949
#define SDL_YUY2_OVERLAY 0x32595559
#define SDL_UYVY_OVERLAY 0x59565955
#define SDL_YVYU_OVERLAY 0x55595659
typedef struct SDL_Overlay {
    Uint32 format;
    int w, h;
    int planes;
    Uint16 *pitches;
    Uint8 **pixels;
    struct private_yuvhwfuncs *hwfuncs;
    struct private_yuvhwdata *hwdata;
    Uint32 hw_overlay :1;
    Uint32 UnusedBits :31;
} SDL_Overlay;
SDL_Overlay *SDL_CreateYUVOverlay(int width, int height, Uint32 format, SDL_Surface *display);
int SDL_LockYUVOverlay(SDL_Overlay *overlay);
void SDL_UnlockYUVOverlay(SDL_Overlay *overlay);
int SDL_DisplayYUVOverlay(SDL_Overlay *overlay, SDL_Rect *dstrect);
void SDL_FreeYUVOverlay(SDL_Overlay *overlay);

/* An OpenGL display: SDL_SetVideoMode with SDL_OPENGL makes the context, and this pair is all a
   program then asks of SDL about it. */
typedef enum {
    SDL_GL_RED_SIZE, SDL_GL_GREEN_SIZE, SDL_GL_BLUE_SIZE, SDL_GL_ALPHA_SIZE, SDL_GL_BUFFER_SIZE,
    SDL_GL_DOUBLEBUFFER, SDL_GL_DEPTH_SIZE, SDL_GL_STENCIL_SIZE, SDL_GL_ACCUM_RED_SIZE, SDL_GL_ACCUM_GREEN_SIZE,
    SDL_GL_ACCUM_BLUE_SIZE, SDL_GL_ACCUM_ALPHA_SIZE, SDL_GL_STEREO, SDL_GL_MULTISAMPLEBUFFERS, SDL_GL_MULTISAMPLESAMPLES,
    SDL_GL_ACCELERATED_VISUAL, SDL_GL_SWAP_CONTROL
} SDL_GLattr;
int SDL_GL_SetAttribute(SDL_GLattr attr, int value);
int SDL_GL_GetAttribute(SDL_GLattr attr, int *value);
void SDL_GL_SwapBuffers(void);
void *SDL_GL_GetProcAddress(const char *proc);

/*
 * SDLKey is an ENUM, four bytes wide, and SDL2 renamed it SDL_Keycode -- which is what made a
 * program compiled against 1.2 fail to parse when it was handed SDL2's header. The values are SDL
 * 1.2's SDL_keysym.h: the printable keys are their ASCII codes and the rest are not, which is exactly
 * the part that cannot be guessed.
 */
typedef enum {
    SDLK_UNKNOWN = 0, SDLK_FIRST = 0,
    SDLK_BACKSPACE = 8, SDLK_TAB = 9, SDLK_CLEAR = 12, SDLK_RETURN = 13, SDLK_PAUSE = 19,
    SDLK_ESCAPE = 27,
    SDLK_SPACE = 32, SDLK_EXCLAIM = 33, SDLK_QUOTEDBL = 34, SDLK_HASH = 35, SDLK_DOLLAR = 36,
    SDLK_AMPERSAND = 38, SDLK_QUOTE = 39, SDLK_LEFTPAREN = 40, SDLK_RIGHTPAREN = 41, SDLK_ASTERISK = 42,
    SDLK_PLUS = 43, SDLK_COMMA = 44, SDLK_MINUS = 45, SDLK_PERIOD = 46, SDLK_SLASH = 47,
    SDLK_0 = 48, SDLK_1 = 49, SDLK_2 = 50, SDLK_3 = 51, SDLK_4 = 52,
    SDLK_5 = 53, SDLK_6 = 54, SDLK_7 = 55, SDLK_8 = 56, SDLK_9 = 57,
    SDLK_COLON = 58, SDLK_SEMICOLON = 59, SDLK_LESS = 60, SDLK_EQUALS = 61, SDLK_GREATER = 62,
    SDLK_QUESTION = 63, SDLK_AT = 64,
    SDLK_LEFTBRACKET = 91, SDLK_BACKSLASH = 92, SDLK_RIGHTBRACKET = 93, SDLK_CARET = 94,
    SDLK_UNDERSCORE = 95, SDLK_BACKQUOTE = 96,
    SDLK_a = 97, SDLK_b = 98, SDLK_c = 99, SDLK_d = 100, SDLK_e = 101, SDLK_f = 102, SDLK_g = 103,
    SDLK_h = 104, SDLK_i = 105, SDLK_j = 106, SDLK_k = 107, SDLK_l = 108, SDLK_m = 109, SDLK_n = 110,
    SDLK_o = 111, SDLK_p = 112, SDLK_q = 113, SDLK_r = 114, SDLK_s = 115, SDLK_t = 116, SDLK_u = 117,
    SDLK_v = 118, SDLK_w = 119, SDLK_x = 120, SDLK_y = 121, SDLK_z = 122,
    SDLK_DELETE = 127,
    SDLK_KP0 = 256, SDLK_KP1 = 257, SDLK_KP2 = 258, SDLK_KP3 = 259, SDLK_KP4 = 260,
    SDLK_KP5 = 261, SDLK_KP6 = 262, SDLK_KP7 = 263, SDLK_KP8 = 264, SDLK_KP9 = 265,
    SDLK_KP_PERIOD = 266, SDLK_KP_DIVIDE = 267, SDLK_KP_MULTIPLY = 268, SDLK_KP_MINUS = 269,
    SDLK_KP_PLUS = 270, SDLK_KP_ENTER = 271, SDLK_KP_EQUALS = 272,
    SDLK_UP = 273, SDLK_DOWN = 274, SDLK_RIGHT = 275, SDLK_LEFT = 276,
    SDLK_INSERT = 277, SDLK_HOME = 278, SDLK_END = 279, SDLK_PAGEUP = 280, SDLK_PAGEDOWN = 281,
    SDLK_F1 = 282, SDLK_F2 = 283, SDLK_F3 = 284, SDLK_F4 = 285, SDLK_F5 = 286, SDLK_F6 = 287,
    SDLK_F7 = 288, SDLK_F8 = 289, SDLK_F9 = 290, SDLK_F10 = 291, SDLK_F11 = 292, SDLK_F12 = 293,
    SDLK_F13 = 294, SDLK_F14 = 295, SDLK_F15 = 296,
    SDLK_NUMLOCK = 300, SDLK_CAPSLOCK = 301, SDLK_SCROLLOCK = 302,
    SDLK_RSHIFT = 303, SDLK_LSHIFT = 304, SDLK_RCTRL = 305, SDLK_LCTRL = 306,
    SDLK_RALT = 307, SDLK_LALT = 308, SDLK_RMETA = 309, SDLK_LMETA = 310,
    SDLK_LSUPER = 311, SDLK_RSUPER = 312, SDLK_MODE = 313, SDLK_COMPOSE = 314,
    SDLK_HELP = 315, SDLK_PRINT = 316, SDLK_SYSREQ = 317, SDLK_BREAK = 318, SDLK_MENU = 319,
    SDLK_POWER = 320, SDLK_EURO = 321, SDLK_UNDO = 322,
    SDLK_LAST = 323
} SDLKey;

/* The modifiers held when a key event was made: ScummVM reads them (Alt+Enter, Ctrl+key). */
typedef enum {
    KMOD_NONE = 0x0000, KMOD_LSHIFT = 0x0001, KMOD_RSHIFT = 0x0002, KMOD_LCTRL = 0x0040, KMOD_RCTRL = 0x0080,
    KMOD_LALT = 0x0100, KMOD_RALT = 0x0200, KMOD_LMETA = 0x0400, KMOD_RMETA = 0x0800,
    KMOD_NUM = 0x1000, KMOD_CAPS = 0x2000, KMOD_MODE = 0x4000, KMOD_RESERVED = 0x8000
} SDLMod;
#define KMOD_CTRL  (KMOD_LCTRL|KMOD_RCTRL)
#define KMOD_SHIFT (KMOD_LSHIFT|KMOD_RSHIFT)
#define KMOD_ALT   (KMOD_LALT|KMOD_RALT)
#define KMOD_META  (KMOD_LMETA|KMOD_RMETA)
SDLMod SDL_GetModState(void);
void SDL_SetModState(SDLMod modstate);
char *SDL_GetKeyName(SDLKey key);

typedef struct SDL_keysym {
    Uint8 scancode;
    SDLKey sym;
    SDLMod mod;
    Uint16 unicode;
} SDL_keysym;

#define SDL_RELEASED 0
#define SDL_PRESSED  1

#define SDL_NOEVENT          0
#define SDL_ACTIVEEVENT      1
#define SDL_KEYDOWN          2
#define SDL_KEYUP            3
#define SDL_MOUSEMOTION      4
#define SDL_MOUSEBUTTONDOWN  5
#define SDL_MOUSEBUTTONUP    6
#define SDL_JOYAXISMOTION    7
#define SDL_JOYBALLMOTION    8
#define SDL_JOYHATMOTION     9
#define SDL_JOYBUTTONDOWN   10
#define SDL_JOYBUTTONUP     11
#define SDL_QUIT            12
#define SDL_SYSWMEVENT      13
#define SDL_VIDEORESIZE     16
#define SDL_VIDEOEXPOSE     17
#define SDL_USEREVENT       24

/* SDL_ActiveEvent's state: which kind of focus was gained or lost. */
#define SDL_APPMOUSEFOCUS 0x01
#define SDL_APPINPUTFOCUS 0x02
#define SDL_APPACTIVE     0x04

#define SDL_QUERY   -1
#define SDL_IGNORE   0
#define SDL_DISABLE  0
#define SDL_ENABLE   1

#define SDL_DEFAULT_REPEAT_DELAY    500
#define SDL_DEFAULT_REPEAT_INTERVAL 30

/* Every event begins with a Uint8 type -- a Uint32 in SDL2, which is the other silent difference. */
typedef struct SDL_ActiveEvent {
    Uint8 type;
    Uint8 gain;
    Uint8 state;
} SDL_ActiveEvent;

typedef struct SDL_KeyboardEvent {
    Uint8 type;
    Uint8 which;
    Uint8 state;
    SDL_keysym keysym;
} SDL_KeyboardEvent;

typedef struct SDL_MouseMotionEvent {
    Uint8 type;
    Uint8 which;
    Uint8 state;
    Uint16 x, y;
    Sint16 xrel, yrel;
} SDL_MouseMotionEvent;

typedef struct SDL_MouseButtonEvent {
    Uint8 type;
    Uint8 which;
    Uint8 button;
    Uint8 state;
    Uint16 x, y;
} SDL_MouseButtonEvent;

typedef struct SDL_JoyAxisEvent {
    Uint8 type;
    Uint8 which;
    Uint8 axis;
    Sint16 value;
} SDL_JoyAxisEvent;

typedef struct SDL_JoyButtonEvent {
    Uint8 type;
    Uint8 which;
    Uint8 button;
    Uint8 state;
} SDL_JoyButtonEvent;

typedef struct SDL_JoyBallEvent {
    Uint8 type;
    Uint8 which;
    Uint8 ball;
    Sint16 xrel;
    Sint16 yrel;
} SDL_JoyBallEvent;

typedef struct SDL_JoyHatEvent {
    Uint8 type;
    Uint8 which;
    Uint8 hat;
    Uint8 value;
} SDL_JoyHatEvent;

typedef struct SDL_ExposeEvent {
    Uint8 type;
} SDL_ExposeEvent;

typedef struct SDL_QuitEvent {
    Uint8 type;
} SDL_QuitEvent;

typedef struct SDL_UserEvent {
    Uint8 type;
    int code;
    void *data1;
    void *data2;
} SDL_UserEvent;

struct SDL_SysWMmsg;
typedef struct SDL_SysWMmsg SDL_SysWMmsg;
typedef struct SDL_SysWMEvent {
    Uint8 type;
    SDL_SysWMmsg *msg;
} SDL_SysWMEvent;

typedef struct SDL_ResizeEvent {
    Uint8 type;
    int w;
    int h;
} SDL_ResizeEvent;

/* 20 bytes, which the keyboard member is what decides. */
typedef union SDL_Event {
    Uint8 type;
    SDL_ActiveEvent active;
    SDL_KeyboardEvent key;
    SDL_MouseMotionEvent motion;
    SDL_MouseButtonEvent button;
    SDL_JoyAxisEvent jaxis;
    SDL_JoyBallEvent jball;
    SDL_JoyButtonEvent jbutton;
    SDL_JoyHatEvent jhat;
    SDL_ResizeEvent resize;
    SDL_ExposeEvent expose;
    SDL_QuitEvent quit;
    SDL_UserEvent user;
    SDL_SysWMEvent syswm;
} SDL_Event;

int SDL_PollEvent(SDL_Event *event);
int SDL_PushEvent(SDL_Event *event);
typedef int (*SDL_EventFilter)(const SDL_Event *event);
void SDL_SetEventFilter(SDL_EventFilter filter);
SDL_EventFilter SDL_GetEventFilter(void);
#define SDL_EVENTMASK(X) (1 << (X))
#define SDL_ACTIVEEVENTMASK SDL_EVENTMASK(SDL_ACTIVEEVENT)
#define SDL_KEYDOWNMASK SDL_EVENTMASK(SDL_KEYDOWN)
#define SDL_KEYUPMASK SDL_EVENTMASK(SDL_KEYUP)
#define SDL_KEYEVENTMASK (SDL_EVENTMASK(SDL_KEYDOWN) | SDL_EVENTMASK(SDL_KEYUP))
#define SDL_MOUSEMOTIONMASK SDL_EVENTMASK(SDL_MOUSEMOTION)
#define SDL_MOUSEBUTTONDOWNMASK SDL_EVENTMASK(SDL_MOUSEBUTTONDOWN)
#define SDL_MOUSEBUTTONUPMASK SDL_EVENTMASK(SDL_MOUSEBUTTONUP)
#define SDL_MOUSEEVENTMASK (SDL_EVENTMASK(SDL_MOUSEMOTION) | SDL_EVENTMASK(SDL_MOUSEBUTTONDOWN) | SDL_EVENTMASK(SDL_MOUSEBUTTONUP))
#define SDL_QUITMASK SDL_EVENTMASK(SDL_QUIT)
#define SDL_ALLEVENTS 0xFFFFFFFF
typedef enum { SDL_ADDEVENT, SDL_PEEKEVENT, SDL_GETEVENT } SDL_eventaction;
int SDL_PeepEvents(SDL_Event *events, int numevents, SDL_eventaction action, Uint32 mask);
int SDL_WaitEvent(SDL_Event *event);
int SDL_EnableUNICODE(int enable);
int SDL_EnableKeyRepeat(int delay, int interval);
Uint8 *SDL_GetKeyState(int *numkeys);

#define SDL_BUTTON(X)     (1 << ((X) - 1))
#define SDL_BUTTON_LEFT   1
#define SDL_BUTTON_MIDDLE 2
#define SDL_BUTTON_RIGHT  3
#define SDL_BUTTON_WHEELUP   4
#define SDL_BUTTON_WHEELDOWN 5

Uint8 SDL_GetMouseState(int *x, int *y);
void SDL_WarpMouse(Uint16 x, Uint16 y);
Uint8 SDL_GetRelativeMouseState(int *x, int *y);
typedef struct WMcursor WMcursor;
typedef struct SDL_Cursor {
    SDL_Rect area;
    Sint16 hot_x, hot_y;
    Uint8 *data;
    Uint8 *mask;
    Uint8 *save[2];
    WMcursor *wm_cursor;
} SDL_Cursor;
SDL_Cursor *SDL_CreateCursor(Uint8 *data, Uint8 *mask, int w, int h, int hot_x, int hot_y);
void SDL_SetCursor(SDL_Cursor *cursor);
SDL_Cursor *SDL_GetCursor(void);
void SDL_FreeCursor(SDL_Cursor *cursor);
void SDL_PumpEvents(void);
Uint8 SDL_EventState(Uint8 type, int state);
Uint8 SDL_GetAppState(void);

struct _SDL_Joystick;
typedef struct _SDL_Joystick SDL_Joystick;
int SDL_NumJoysticks(void);
SDL_Joystick *SDL_JoystickOpen(int device_index);
void SDL_JoystickClose(SDL_Joystick *joystick);
Sint16 SDL_JoystickGetAxis(SDL_Joystick *joystick, int axis);
Uint8 SDL_JoystickGetButton(SDL_Joystick *joystick, int button);
const char *SDL_JoystickName(int device_index);
int SDL_JoystickNumAxes(SDL_Joystick *joystick);
int SDL_JoystickNumBalls(SDL_Joystick *joystick);
int SDL_JoystickNumHats(SDL_Joystick *joystick);
int SDL_JoystickNumButtons(SDL_Joystick *joystick);
Uint8 SDL_JoystickGetHat(SDL_Joystick *joystick, int hat);
int SDL_JoystickOpened(int device_index);
int SDL_JoystickIndex(SDL_Joystick *joystick);
int SDL_JoystickGetBall(SDL_Joystick *joystick, int ball, int *dx, int *dy);
void SDL_JoystickUpdate(void);
int SDL_JoystickEventState(int state);
#define SDL_HAT_CENTERED  0x00
#define SDL_HAT_UP        0x01
#define SDL_HAT_RIGHT     0x02
#define SDL_HAT_DOWN      0x04
#define SDL_HAT_LEFT      0x08
#define SDL_HAT_RIGHTUP   (SDL_HAT_RIGHT | SDL_HAT_UP)
#define SDL_HAT_RIGHTDOWN (SDL_HAT_RIGHT | SDL_HAT_DOWN)
#define SDL_HAT_LEFTUP    (SDL_HAT_LEFT | SDL_HAT_UP)
#define SDL_HAT_LEFTDOWN  (SDL_HAT_LEFT | SDL_HAT_DOWN)

void SDL_LockAudio(void);
void SDL_UnlockAudio(void);
void SDL_PauseAudio(int pause_on);
typedef enum { SDL_AUDIO_STOPPED = 0, SDL_AUDIO_PLAYING, SDL_AUDIO_PAUSED } SDL_audiostatus;
SDL_audiostatus SDL_GetAudioStatus(void);
void SDL_CloseAudio(void);

#endif
`;


/* SDL_net 1.2.8's, the subset of its UDP half a game reaches. There is no network in the page:
   SDLNet_Init succeeds and every socket fails to open (see sdl12.js), as on a host with no route. */
const SDL_NET_12 = `
#ifndef _SDL_NET_H
#define _SDL_NET_H
#include "SDL.h"
typedef struct { Uint32 host; Uint16 port; } IPaddress;
#ifndef INADDR_ANY
#define INADDR_ANY 0x00000000
#endif
#ifndef INADDR_NONE
#define INADDR_NONE 0xFFFFFFFF
#endif
#ifndef INADDR_BROADCAST
#define INADDR_BROADCAST 0xFFFFFFFF
#endif
int SDLNet_Init(void);
void SDLNet_Quit(void);
int SDLNet_ResolveHost(IPaddress *address, const char *host, Uint16 port);
#define SDLNET_MAX_UDPCHANNELS 32
#define SDLNET_MAX_UDPADDRESSES 4
typedef struct _UDPsocket *UDPsocket;
typedef struct {
    int channel;
    Uint8 *data;
    int len;
    int maxlen;
    int status;
    IPaddress address;
} UDPpacket;
UDPpacket *SDLNet_AllocPacket(int size);
void SDLNet_FreePacket(UDPpacket *packet);
UDPsocket SDLNet_UDP_Open(Uint16 port);
int SDLNet_UDP_Send(UDPsocket sock, int channel, UDPpacket *packet);
int SDLNet_UDP_Recv(UDPsocket sock, UDPpacket *packet);
void SDLNet_UDP_Close(UDPsocket sock);
#define SDLNet_GetError SDL_GetError
#define SDLNet_Write16(value, areap) (*(Uint16 *)(areap) = SDL_SwapBE16(value))
#define SDLNet_Write32(value, areap) *(Uint32 *)(areap) = SDL_SwapBE32(value);
#define SDLNet_Read16(areap) (SDL_SwapBE16(*(Uint16 *)(areap)))
#define SDLNet_Read32(areap) (SDL_SwapBE32(*(Uint32 *)(areap)))
#endif
`;

/* SDL_mixer is not here: it is its own library and did not change across the two SDL majors for
   the entry points these programs use, so src/env/sdlmixer.js supplies it to both environments. */
export const SDL12_HEADERS = {
  'SDL.h': SDL_MAIN_12,
  'SDL/SDL.h': SDL_MAIN_12,
  'SDL_stdinc.h': SDL_STDINC_12,
  'SDL_endian.h': SDL_ENDIAN_12,
  // Older programs include it by this name; in SDL 1.2 it only includes SDL_endian.h.
  'SDL_byteorder.h': '#include "SDL_endian.h"\n',
  // SDL 1.2.15's SDL_types.h is a compatibility name: all it does is include SDL_stdinc.h.
  'SDL_types.h': '#include "SDL_stdinc.h"\n',
  'SDL/SDL_types.h': '#include "SDL_stdinc.h"\n',
  'SDL/SDL_endian.h': '#include "SDL_endian.h"\n',
  'SDL_mutex.h': SDL_MUTEX_12,
  'SDL_thread.h': SDL_THREAD_12,
  // SDL 1.2 declares the CD-ROM in its own header, which SDL.h includes: here SDL.h holds it.
  'SDL_net.h': SDL_NET_12,
  'SDL/SDL_net.h': SDL_NET_12,
  // SDL's headers for one subject each: a library over SDL includes those it needs (SDL_mixer.h itself does). SDL.h holds them all here.
  ...Object.fromEntries(['joystick', 'rwops', 'audio', 'timer', 'version', 'error', 'video', 'events', 'keyboard', 'keysym', 'mouse', 'active', 'config', 'platform', 'cpuinfo', 'quit']
    .map((n) => [`SDL_${n}.h`, '#include "SDL.h"\n'])),
  'begin_code.h': '#include "SDL_stdinc.h"\n',
  'close_code.h': '',
  'SDL_loadso.h': '#include "SDL_stdinc.h"\nvoid *SDL_LoadObject(const char *sofile);\nvoid *SDL_LoadFunction(void *handle, const char *name);\nvoid SDL_UnloadObject(void *handle);\n',
  'SDL_cdrom.h': '#include "SDL.h"\n',
  'SDL_syswm.h': SDL_SYSWM_12,
  'SDL/SDL_syswm.h': SDL_SYSWM_12,
  'SDL_image.h': SDL_IMAGE_12,
  'SDL/SDL_image.h': SDL_IMAGE_12,
  // SDL 1.2's is GL/gl.h and GL/glu.h, then its own copy of glext.h unless NO_SDL_GLEXT: PRISM's
  // glext.h is that copy (DOSBox's sdlmain.cpp names the ARB buffer objects through it).
  'SDL_opengl.h': '#include <GL/gl.h>\n#include <GL/glu.h>\n#ifndef NO_SDL_GLEXT\n#include <GL/glext.h>\n#endif\n',
  'SDL/SDL_opengl.h': '#include <GL/gl.h>\n#include <GL/glu.h>\n#ifndef NO_SDL_GLEXT\n#include <GL/glext.h>\n#endif\n',
};
