// headers-sdl2.js — the SDL2 a program of the OpenDUNE/OpenTyrian family includes.
//
// Written for OpenTyrian, and every declaration here is named by its source: 79 distinct SDL
// functions across 52 units, gathered before a line of this file existed. Nothing is anticipated.
//
// The struct layouts are SDL's REAL ones rather than something convenient, and that is not
// politeness. A program reads `surface->pixels`, `surface->pitch` and `format->BytesPerPixel`
// itself, so those offsets are a contract between this header and whatever fills the struct -- the
// same contract `union REGS` is between headers-watcom.js and env/watcom.js.
//
// This file exists to be compiled against, not to work: with it, PRISM's undefined-symbol report
// says exactly which of the 79 the program actually CALLS, which is a smaller number than grep
// finds and the right size for an implementation to aim at.

const SDL_STDINC = `
#ifndef _PRISM_SDL_STDINC_H
#define _PRISM_SDL_STDINC_H
#include <stddef.h>
#include <stdarg.h>
/*
 * The real SDL_stdinc.h pulls in <stdint.h>, and programs rely on it: OpenTyrian's file.h uses
 * uint8_t while including only SDL_endian.h. Faithful rather than accommodating.
 */
#include <stdint.h>
typedef unsigned char  Uint8;
typedef signed char    Sint8;
typedef unsigned short Uint16;
typedef signed short   Sint16;
typedef unsigned int   Uint32;
typedef signed int     Sint32;
typedef unsigned long long Uint64;
typedef signed long long   Sint64;
typedef enum { SDL_FALSE = 0, SDL_TRUE = 1 } SDL_bool;
#define SDL_COMPILE_TIME_ASSERT(name, x) typedef int SDL_compile_time_assert_ ## name[(x) * 2 - 1]
void SDL_free(void *mem);
void *SDL_memset(void *dst, int c, size_t len);
#define SDL_zero(x) SDL_memset(&(x), 0, sizeof((x)))
#define SDL_zerop(x) SDL_memset((x), 0, sizeof(*(x)))
#define SDL_zeroa(x) SDL_memset((x), 0, sizeof((x)))
size_t SDL_strlen(const char *str);
size_t SDL_strlcpy(char *dst, const char *src, size_t maxlen);
/* SDL's own allocator and string functions are the C library's here, as on Linux. */
#include <stdlib.h>
#include <string.h>
#define SDL_malloc malloc
#define SDL_calloc calloc
#define SDL_realloc realloc
#define SDL_strchr strchr
#define SDL_strcmp strcmp
#define SDL_memcpy memcpy
#define SDL_stack_alloc(type, count) (type *)SDL_malloc(sizeof(type) * (count))
#define SDL_stack_free(data) SDL_free(data)
/* A release build: SDL_ASSERT_LEVEL 1, at which SDL_assert evaluates nothing. */
#define SDL_assert(condition) ((void)sizeof(condition))
#define SDL_assert_release(condition) ((void)sizeof(condition))
int SDL_vsnprintf(char *text, size_t maxlen, const char *fmt, va_list ap);
#endif
`;

/* Byte order. The target is i386, so this is settled, and the swaps are the ones OpenTyrian calls. */
const SDL_ENDIAN = `
#ifndef _PRISM_SDL_ENDIAN_H
#define _PRISM_SDL_ENDIAN_H
#include <SDL_stdinc.h>
#define SDL_LIL_ENDIAN 1234
#define SDL_BIG_ENDIAN 4321
#define SDL_BYTEORDER  SDL_LIL_ENDIAN
#define SDL_Swap16(x) ((Uint16)((((Uint16)(x)) << 8) | (((Uint16)(x)) >> 8)))
#define SDL_SwapLE16(x) (x)
#define SDL_SwapLE32(x) (x)
#define SDL_SwapBE16(x) ((Uint16)((((Uint16)(x)) << 8) | (((Uint16)(x)) >> 8)))
#define SDL_SwapBE32(x) ((Uint32)((((Uint32)(x)) << 24) | ((((Uint32)(x)) << 8) & 0x00FF0000) | \\
                                  ((((Uint32)(x)) >> 8) & 0x0000FF00) | (((Uint32)(x)) >> 24)))
#endif
`;

/*
 * Scancodes, in SDL's own order -- which is the USB HID usage table, not an invention. The values
 * matter because OpenTyrian writes key bindings to its config file BY NAME and reads them back
 * through SDL_GetScancodeFromName, so a name and a number have to agree with each other.
 */
const SDL_SCANCODE = `
#ifndef _PRISM_SDL_SCANCODE_H
#define _PRISM_SDL_SCANCODE_H
typedef enum {
    SDL_SCANCODE_UNKNOWN = 0,
    SDL_SCANCODE_A = 4, SDL_SCANCODE_B, SDL_SCANCODE_C, SDL_SCANCODE_D, SDL_SCANCODE_E,
    SDL_SCANCODE_F, SDL_SCANCODE_G, SDL_SCANCODE_H, SDL_SCANCODE_I, SDL_SCANCODE_J,
    SDL_SCANCODE_K, SDL_SCANCODE_L, SDL_SCANCODE_M, SDL_SCANCODE_N, SDL_SCANCODE_O,
    SDL_SCANCODE_P, SDL_SCANCODE_Q, SDL_SCANCODE_R, SDL_SCANCODE_S, SDL_SCANCODE_T,
    SDL_SCANCODE_U, SDL_SCANCODE_V, SDL_SCANCODE_W, SDL_SCANCODE_X, SDL_SCANCODE_Y,
    SDL_SCANCODE_Z,
    SDL_SCANCODE_1 = 30, SDL_SCANCODE_2, SDL_SCANCODE_3, SDL_SCANCODE_4, SDL_SCANCODE_5,
    SDL_SCANCODE_6, SDL_SCANCODE_7, SDL_SCANCODE_8, SDL_SCANCODE_9, SDL_SCANCODE_0,
    SDL_SCANCODE_RETURN = 40, SDL_SCANCODE_ESCAPE, SDL_SCANCODE_BACKSPACE, SDL_SCANCODE_TAB,
    SDL_SCANCODE_SPACE, SDL_SCANCODE_MINUS, SDL_SCANCODE_EQUALS, SDL_SCANCODE_LEFTBRACKET,
    SDL_SCANCODE_RIGHTBRACKET, SDL_SCANCODE_BACKSLASH, SDL_SCANCODE_NONUSHASH,
    SDL_SCANCODE_SEMICOLON, SDL_SCANCODE_APOSTROPHE, SDL_SCANCODE_GRAVE, SDL_SCANCODE_COMMA,
    SDL_SCANCODE_PERIOD, SDL_SCANCODE_SLASH, SDL_SCANCODE_CAPSLOCK,
    SDL_SCANCODE_F1 = 58, SDL_SCANCODE_F2, SDL_SCANCODE_F3, SDL_SCANCODE_F4, SDL_SCANCODE_F5,
    SDL_SCANCODE_F6, SDL_SCANCODE_F7, SDL_SCANCODE_F8, SDL_SCANCODE_F9, SDL_SCANCODE_F10,
    SDL_SCANCODE_F11, SDL_SCANCODE_F12,
    SDL_SCANCODE_PRINTSCREEN = 70, SDL_SCANCODE_SCROLLLOCK, SDL_SCANCODE_PAUSE,
    SDL_SCANCODE_INSERT, SDL_SCANCODE_HOME, SDL_SCANCODE_PAGEUP, SDL_SCANCODE_DELETE,
    SDL_SCANCODE_END, SDL_SCANCODE_PAGEDOWN, SDL_SCANCODE_RIGHT, SDL_SCANCODE_LEFT,
    SDL_SCANCODE_DOWN, SDL_SCANCODE_UP,
    SDL_SCANCODE_NUMLOCKCLEAR = 83, SDL_SCANCODE_KP_DIVIDE, SDL_SCANCODE_KP_MULTIPLY,
    SDL_SCANCODE_KP_MINUS, SDL_SCANCODE_KP_PLUS, SDL_SCANCODE_KP_ENTER,
    SDL_SCANCODE_KP_1 = 89, SDL_SCANCODE_KP_2, SDL_SCANCODE_KP_3, SDL_SCANCODE_KP_4,
    SDL_SCANCODE_KP_5, SDL_SCANCODE_KP_6, SDL_SCANCODE_KP_7, SDL_SCANCODE_KP_8,
    SDL_SCANCODE_KP_9, SDL_SCANCODE_KP_0, SDL_SCANCODE_KP_PERIOD,
    SDL_SCANCODE_NONUSBACKSLASH = 100,
    SDL_SCANCODE_APPLICATION = 101,
    SDL_SCANCODE_MUTE = 127, SDL_SCANCODE_VOLUMEUP, SDL_SCANCODE_VOLUMEDOWN,
    SDL_SCANCODE_CLEAR = 156,
    SDL_SCANCODE_RETURN2 = 158,
    SDL_SCANCODE_LCTRL = 224, SDL_SCANCODE_LSHIFT, SDL_SCANCODE_LALT, SDL_SCANCODE_LGUI,
    SDL_SCANCODE_RCTRL, SDL_SCANCODE_RSHIFT, SDL_SCANCODE_RALT, SDL_SCANCODE_RGUI,
    SDL_SCANCODE_AUDIOMUTE = 262,
    /* The rest of SDL 2.26.5's scancodes, numbered as its SDL_scancode.h numbers them. */
    SDL_SCANCODE_POWER = 102, SDL_SCANCODE_KP_EQUALS = 103, SDL_SCANCODE_F13 = 104,
    SDL_SCANCODE_F14 = 105, SDL_SCANCODE_F15 = 106, SDL_SCANCODE_F16 = 107, SDL_SCANCODE_F17 = 108,
    SDL_SCANCODE_F18 = 109, SDL_SCANCODE_F19 = 110, SDL_SCANCODE_F20 = 111, SDL_SCANCODE_F21 = 112,
    SDL_SCANCODE_F22 = 113, SDL_SCANCODE_F23 = 114, SDL_SCANCODE_F24 = 115,
    SDL_SCANCODE_EXECUTE = 116, SDL_SCANCODE_HELP = 117, SDL_SCANCODE_MENU = 118,
    SDL_SCANCODE_SELECT = 119, SDL_SCANCODE_STOP = 120, SDL_SCANCODE_AGAIN = 121,
    SDL_SCANCODE_UNDO = 122, SDL_SCANCODE_CUT = 123, SDL_SCANCODE_COPY = 124,
    SDL_SCANCODE_PASTE = 125, SDL_SCANCODE_FIND = 126, SDL_SCANCODE_KP_COMMA = 133,
    SDL_SCANCODE_KP_EQUALSAS400 = 134, SDL_SCANCODE_INTERNATIONAL1 = 135,
    SDL_SCANCODE_INTERNATIONAL2 = 136, SDL_SCANCODE_INTERNATIONAL3 = 137,
    SDL_SCANCODE_INTERNATIONAL4 = 138, SDL_SCANCODE_INTERNATIONAL5 = 139,
    SDL_SCANCODE_INTERNATIONAL6 = 140, SDL_SCANCODE_INTERNATIONAL7 = 141,
    SDL_SCANCODE_INTERNATIONAL8 = 142, SDL_SCANCODE_INTERNATIONAL9 = 143, SDL_SCANCODE_LANG1 = 144,
    SDL_SCANCODE_LANG2 = 145, SDL_SCANCODE_LANG3 = 146, SDL_SCANCODE_LANG4 = 147,
    SDL_SCANCODE_LANG5 = 148, SDL_SCANCODE_LANG6 = 149, SDL_SCANCODE_LANG7 = 150,
    SDL_SCANCODE_LANG8 = 151, SDL_SCANCODE_LANG9 = 152, SDL_SCANCODE_ALTERASE = 153,
    SDL_SCANCODE_SYSREQ = 154, SDL_SCANCODE_CANCEL = 155, SDL_SCANCODE_PRIOR = 157,
    SDL_SCANCODE_SEPARATOR = 159, SDL_SCANCODE_OUT = 160, SDL_SCANCODE_OPER = 161,
    SDL_SCANCODE_CLEARAGAIN = 162, SDL_SCANCODE_CRSEL = 163, SDL_SCANCODE_EXSEL = 164,
    SDL_SCANCODE_KP_00 = 176, SDL_SCANCODE_KP_000 = 177, SDL_SCANCODE_THOUSANDSSEPARATOR = 178,
    SDL_SCANCODE_DECIMALSEPARATOR = 179, SDL_SCANCODE_CURRENCYUNIT = 180,
    SDL_SCANCODE_CURRENCYSUBUNIT = 181, SDL_SCANCODE_KP_LEFTPAREN = 182,
    SDL_SCANCODE_KP_RIGHTPAREN = 183, SDL_SCANCODE_KP_LEFTBRACE = 184,
    SDL_SCANCODE_KP_RIGHTBRACE = 185, SDL_SCANCODE_KP_TAB = 186, SDL_SCANCODE_KP_BACKSPACE = 187,
    SDL_SCANCODE_KP_A = 188, SDL_SCANCODE_KP_B = 189, SDL_SCANCODE_KP_C = 190,
    SDL_SCANCODE_KP_D = 191, SDL_SCANCODE_KP_E = 192, SDL_SCANCODE_KP_F = 193,
    SDL_SCANCODE_KP_XOR = 194, SDL_SCANCODE_KP_POWER = 195, SDL_SCANCODE_KP_PERCENT = 196,
    SDL_SCANCODE_KP_LESS = 197, SDL_SCANCODE_KP_GREATER = 198, SDL_SCANCODE_KP_AMPERSAND = 199,
    SDL_SCANCODE_KP_DBLAMPERSAND = 200, SDL_SCANCODE_KP_VERTICALBAR = 201,
    SDL_SCANCODE_KP_DBLVERTICALBAR = 202, SDL_SCANCODE_KP_COLON = 203, SDL_SCANCODE_KP_HASH = 204,
    SDL_SCANCODE_KP_SPACE = 205, SDL_SCANCODE_KP_AT = 206, SDL_SCANCODE_KP_EXCLAM = 207,
    SDL_SCANCODE_KP_MEMSTORE = 208, SDL_SCANCODE_KP_MEMRECALL = 209, SDL_SCANCODE_KP_MEMCLEAR = 210,
    SDL_SCANCODE_KP_MEMADD = 211, SDL_SCANCODE_KP_MEMSUBTRACT = 212,
    SDL_SCANCODE_KP_MEMMULTIPLY = 213, SDL_SCANCODE_KP_MEMDIVIDE = 214,
    SDL_SCANCODE_KP_PLUSMINUS = 215, SDL_SCANCODE_KP_CLEAR = 216, SDL_SCANCODE_KP_CLEARENTRY = 217,
    SDL_SCANCODE_KP_BINARY = 218, SDL_SCANCODE_KP_OCTAL = 219, SDL_SCANCODE_KP_DECIMAL = 220,
    SDL_SCANCODE_KP_HEXADECIMAL = 221, SDL_SCANCODE_MODE = 257, SDL_SCANCODE_AUDIONEXT = 258,
    SDL_SCANCODE_AUDIOPREV = 259, SDL_SCANCODE_AUDIOSTOP = 260, SDL_SCANCODE_AUDIOPLAY = 261,
    SDL_SCANCODE_MEDIASELECT = 263, SDL_SCANCODE_WWW = 264, SDL_SCANCODE_MAIL = 265,
    SDL_SCANCODE_CALCULATOR = 266, SDL_SCANCODE_COMPUTER = 267, SDL_SCANCODE_AC_SEARCH = 268,
    SDL_SCANCODE_AC_HOME = 269, SDL_SCANCODE_AC_BACK = 270, SDL_SCANCODE_AC_FORWARD = 271,
    SDL_SCANCODE_AC_STOP = 272, SDL_SCANCODE_AC_REFRESH = 273, SDL_SCANCODE_AC_BOOKMARKS = 274,
    SDL_SCANCODE_BRIGHTNESSDOWN = 275, SDL_SCANCODE_BRIGHTNESSUP = 276,
    SDL_SCANCODE_DISPLAYSWITCH = 277, SDL_SCANCODE_KBDILLUMTOGGLE = 278,
    SDL_SCANCODE_KBDILLUMDOWN = 279, SDL_SCANCODE_KBDILLUMUP = 280, SDL_SCANCODE_EJECT = 281,
    SDL_SCANCODE_SLEEP = 282, SDL_SCANCODE_APP1 = 283, SDL_SCANCODE_APP2 = 284,
    SDL_SCANCODE_AUDIOREWIND = 285, SDL_SCANCODE_AUDIOFASTFORWARD = 286, SDL_SCANCODE_SOFTLEFT = 287,
    SDL_SCANCODE_SOFTRIGHT = 288, SDL_SCANCODE_CALL = 289, SDL_SCANCODE_ENDCALL = 290,
    SDL_NUM_SCANCODES = 512
} SDL_Scancode;
#endif
`;

/*
 * Keycodes. In SDL2 a printable keycode IS its ASCII value -- `SDLK_s` is 's' -- and the rest are a
 * scancode with bit 30 set, which is what SDL_SCANCODE_TO_KEYCODE does. Both spellings are here
 * because both are the real definition, not an approximation of it.
 */
const SDL_KEYCODE = `
#ifndef _PRISM_SDL_KEYCODE_H
#define _PRISM_SDL_KEYCODE_H
#include <SDL_stdinc.h>
#include <SDL_scancode.h>
#define SDLK_SCANCODE_MASK (1 << 30)
#define SDL_SCANCODE_TO_KEYCODE(X) ((X) | SDLK_SCANCODE_MASK)
#define SDLK_UNKNOWN 0
#define SDLK_RETURN '\\r'
#define SDLK_ESCAPE '\\033'
#define SDLK_BACKSPACE '\\b'
#define SDLK_TAB '\\t'
#define SDLK_SPACE ' '
#define SDLK_LEFTBRACKET '['
#define SDLK_DELETE 127
#define SDLK_0 '0'
#define SDLK_1 '1'
#define SDLK_2 '2'
#define SDLK_3 '3'
#define SDLK_4 '4'
#define SDLK_5 '5'
#define SDLK_6 '6'
#define SDLK_7 '7'
#define SDLK_8 '8'
#define SDLK_9 '9'
#define SDLK_MINUS '-'
#define SDLK_EQUALS '='
#define SDLK_PLUS '+'
#define SDLK_F1 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F1)
#define SDLK_F2 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F2)
#define SDLK_F3 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F3)
#define SDLK_F4 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F4)
#define SDLK_F5 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F5)
#define SDLK_F6 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F6)
#define SDLK_F7 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F7)
#define SDLK_F8 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F8)
#define SDLK_F9 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F9)
#define SDLK_F10 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F10)
#define SDLK_F11 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F11)
#define SDLK_F12 SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_F12)
#define SDLK_RIGHT SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_RIGHT)
#define SDLK_LEFT SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_LEFT)
#define SDLK_DOWN SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_DOWN)
#define SDLK_UP SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_UP)
#define SDLK_LCTRL SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_LCTRL)
#define SDLK_LSHIFT SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_LSHIFT)
#define SDLK_LALT SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_LALT)
#define SDLK_RCTRL SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_RCTRL)
#define SDLK_RSHIFT SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_RSHIFT)
#define SDLK_RALT SDL_SCANCODE_TO_KEYCODE(SDL_SCANCODE_RALT)
#define SDLK_RIGHTBRACKET ']'
#define SDLK_a 'a'
#define SDLK_b 'b'
#define SDLK_c 'c'
#define SDLK_d 'd'
#define SDLK_e 'e'
#define SDLK_f 'f'
#define SDLK_g 'g'
#define SDLK_h 'h'
#define SDLK_i 'i'
#define SDLK_j 'j'
#define SDLK_k 'k'
#define SDLK_l 'l'
#define SDLK_m 'm'
#define SDLK_n 'n'
#define SDLK_o 'o'
#define SDLK_p 'p'
#define SDLK_q 'q'
#define SDLK_r 'r'
#define SDLK_s 's'
#define SDLK_t 't'
#define SDLK_u 'u'
#define SDLK_v 'v'
#define SDLK_w 'w'
#define SDLK_x 'x'
#define SDLK_y 'y'
#define SDLK_z 'z'
#define KMOD_NONE   0x0000
#define KMOD_LSHIFT 0x0001
#define KMOD_RSHIFT 0x0002
#define KMOD_LCTRL  0x0040
#define KMOD_RCTRL  0x0080
#define KMOD_LALT   0x0100
#define KMOD_RALT   0x0200
#define KMOD_LGUI   0x0400
#define KMOD_RGUI   0x0800
#define KMOD_CTRL  (KMOD_LCTRL | KMOD_RCTRL)
#define KMOD_SHIFT (KMOD_LSHIFT | KMOD_RSHIFT)
#define KMOD_ALT   (KMOD_LALT | KMOD_RALT)
#define KMOD_GUI   (KMOD_LGUI | KMOD_RGUI)
/* Every other SDL_Keycode and SDL_Keymod of SDL 2.26.5, values as its headers give them. */
#define SDLK_EXCLAIM 33
#define SDLK_QUOTEDBL 34
#define SDLK_HASH 35
#define SDLK_PERCENT 37
#define SDLK_DOLLAR 36
#define SDLK_AMPERSAND 38
#define SDLK_QUOTE 39
#define SDLK_LEFTPAREN 40
#define SDLK_RIGHTPAREN 41
#define SDLK_ASTERISK 42
#define SDLK_SLASH 47
#define SDLK_COLON 58
#define SDLK_LESS 60
#define SDLK_GREATER 62
#define SDLK_QUESTION 63
#define SDLK_AT 64
#define SDLK_BACKSLASH 92
#define SDLK_CARET 94
#define SDLK_UNDERSCORE 95
#define SDLK_BACKQUOTE 96
#define SDLK_POWER 1073741926
#define SDLK_EXECUTE 1073741940
#define SDLK_HELP 1073741941
#define SDLK_MENU 1073741942
#define SDLK_SELECT 1073741943
#define SDLK_STOP 1073741944
#define SDLK_AGAIN 1073741945
#define SDLK_UNDO 1073741946
#define SDLK_CUT 1073741947
#define SDLK_COPY 1073741948
#define SDLK_PASTE 1073741949
#define SDLK_FIND 1073741950
#define SDLK_MUTE 1073741951
#define SDLK_VOLUMEUP 1073741952
#define SDLK_VOLUMEDOWN 1073741953
#define SDLK_KP_COMMA 1073741957
#define SDLK_KP_EQUALSAS400 1073741958
#define SDLK_ALTERASE 1073741977
#define SDLK_SYSREQ 1073741978
#define SDLK_CANCEL 1073741979
#define SDLK_CLEAR 1073741980
#define SDLK_PRIOR 1073741981
#define SDLK_RETURN2 1073741982
#define SDLK_SEPARATOR 1073741983
#define SDLK_OUT 1073741984
#define SDLK_OPER 1073741985
#define SDLK_CLEARAGAIN 1073741986
#define SDLK_CRSEL 1073741987
#define SDLK_EXSEL 1073741988
#define SDLK_KP_00 1073742000
#define SDLK_KP_000 1073742001
#define SDLK_THOUSANDSSEPARATOR 1073742002
#define SDLK_DECIMALSEPARATOR 1073742003
#define SDLK_CURRENCYUNIT 1073742004
#define SDLK_CURRENCYSUBUNIT 1073742005
#define SDLK_KP_LEFTPAREN 1073742006
#define SDLK_KP_RIGHTPAREN 1073742007
#define SDLK_KP_LEFTBRACE 1073742008
#define SDLK_KP_RIGHTBRACE 1073742009
#define SDLK_KP_TAB 1073742010
#define SDLK_KP_BACKSPACE 1073742011
#define SDLK_KP_A 1073742012
#define SDLK_KP_B 1073742013
#define SDLK_KP_C 1073742014
#define SDLK_KP_D 1073742015
#define SDLK_KP_E 1073742016
#define SDLK_KP_F 1073742017
#define SDLK_KP_XOR 1073742018
#define SDLK_KP_POWER 1073742019
#define SDLK_KP_PERCENT 1073742020
#define SDLK_KP_LESS 1073742021
#define SDLK_KP_GREATER 1073742022
#define SDLK_KP_AMPERSAND 1073742023
#define SDLK_KP_DBLAMPERSAND 1073742024
#define SDLK_KP_VERTICALBAR 1073742025
#define SDLK_KP_DBLVERTICALBAR 1073742026
#define SDLK_KP_COLON 1073742027
#define SDLK_KP_HASH 1073742028
#define SDLK_KP_SPACE 1073742029
#define SDLK_KP_AT 1073742030
#define SDLK_KP_EXCLAM 1073742031
#define SDLK_KP_MEMSTORE 1073742032
#define SDLK_KP_MEMRECALL 1073742033
#define SDLK_KP_MEMCLEAR 1073742034
#define SDLK_KP_MEMADD 1073742035
#define SDLK_KP_MEMSUBTRACT 1073742036
#define SDLK_KP_MEMMULTIPLY 1073742037
#define SDLK_KP_MEMDIVIDE 1073742038
#define SDLK_KP_PLUSMINUS 1073742039
#define SDLK_KP_CLEAR 1073742040
#define SDLK_KP_CLEARENTRY 1073742041
#define SDLK_KP_BINARY 1073742042
#define SDLK_KP_OCTAL 1073742043
#define SDLK_KP_DECIMAL 1073742044
#define SDLK_KP_HEXADECIMAL 1073742045
#define SDLK_MODE 1073742081
#define SDLK_AUDIONEXT 1073742082
#define SDLK_AUDIOPREV 1073742083
#define SDLK_AUDIOSTOP 1073742084
#define SDLK_AUDIOPLAY 1073742085
#define SDLK_AUDIOMUTE 1073742086
#define SDLK_MEDIASELECT 1073742087
#define SDLK_WWW 1073742088
#define SDLK_MAIL 1073742089
#define SDLK_CALCULATOR 1073742090
#define SDLK_COMPUTER 1073742091
#define SDLK_AC_SEARCH 1073742092
#define SDLK_AC_HOME 1073742093
#define SDLK_AC_STOP 1073742096
#define SDLK_AC_REFRESH 1073742097
#define SDLK_AC_BOOKMARKS 1073742098
#define SDLK_BRIGHTNESSDOWN 1073742099
#define SDLK_BRIGHTNESSUP 1073742100
#define SDLK_DISPLAYSWITCH 1073742101
#define SDLK_KBDILLUMTOGGLE 1073742102
#define SDLK_KBDILLUMDOWN 1073742103
#define SDLK_KBDILLUMUP 1073742104
#define SDLK_EJECT 1073742105
#define SDLK_SLEEP 1073742106
#define SDLK_APP1 1073742107
#define SDLK_APP2 1073742108
#define SDLK_AUDIOREWIND 1073742109
#define SDLK_AUDIOFASTFORWARD 1073742110
#define SDLK_SOFTLEFT 1073742111
#define SDLK_SOFTRIGHT 1073742112
#define SDLK_CALL 1073742113
#define SDLK_ENDCALL 1073742114
#define KMOD_NUM 4096
#define KMOD_CAPS 8192
#define KMOD_MODE 16384
#define KMOD_SCROLL 32768
#define KMOD_RESERVED 32768
/* The rest of SDL_keycode.h that Dear ImGui's SDL2 backend maps (SDL 2.26.5's values). */
#define SDLK_COMMA 44
#define SDLK_PERIOD 46
#define SDLK_SEMICOLON 59
#define SDLK_CAPSLOCK 1073741881
#define SDLK_PRINTSCREEN 1073741894
#define SDLK_SCROLLLOCK 1073741895
#define SDLK_PAUSE 1073741896
#define SDLK_INSERT 1073741897
#define SDLK_HOME 1073741898
#define SDLK_PAGEUP 1073741899
#define SDLK_END 1073741901
#define SDLK_PAGEDOWN 1073741902
#define SDLK_NUMLOCKCLEAR 1073741907
#define SDLK_KP_DIVIDE 1073741908
#define SDLK_KP_MULTIPLY 1073741909
#define SDLK_KP_MINUS 1073741910
#define SDLK_KP_PLUS 1073741911
#define SDLK_KP_ENTER 1073741912
#define SDLK_KP_1 1073741913
#define SDLK_KP_2 1073741914
#define SDLK_KP_3 1073741915
#define SDLK_KP_4 1073741916
#define SDLK_KP_5 1073741917
#define SDLK_KP_6 1073741918
#define SDLK_KP_7 1073741919
#define SDLK_KP_8 1073741920
#define SDLK_KP_9 1073741921
#define SDLK_KP_0 1073741922
#define SDLK_KP_PERIOD 1073741923
#define SDLK_APPLICATION 1073741925
#define SDLK_KP_EQUALS 1073741927
#define SDLK_F13 1073741928
#define SDLK_F14 1073741929
#define SDLK_F15 1073741930
#define SDLK_F16 1073741931
#define SDLK_F17 1073741932
#define SDLK_F18 1073741933
#define SDLK_F19 1073741934
#define SDLK_F20 1073741935
#define SDLK_F21 1073741936
#define SDLK_F22 1073741937
#define SDLK_F23 1073741938
#define SDLK_F24 1073741939
#define SDLK_AC_BACK 1073742094
#define SDLK_AC_FORWARD 1073742095
#define SDLK_LGUI 1073742051
#define SDLK_RGUI 1073742055
#endif
`;

const SDL_PIXELS = `
#ifndef _PRISM_SDL_PIXELS_H
#define _PRISM_SDL_PIXELS_H
#include <SDL_stdinc.h>
typedef struct SDL_Color { Uint8 r, g, b, a; } SDL_Color;
typedef struct SDL_Palette { int ncolors; SDL_Color *colors; Uint32 version, refcount; } SDL_Palette;
typedef struct SDL_PixelFormat {
    Uint32 format;
    SDL_Palette *palette;
    Uint8 BitsPerPixel, BytesPerPixel, padding[2];
    Uint32 Rmask, Gmask, Bmask, Amask;
    Uint8 Rloss, Gloss, Bloss, Aloss, Rshift, Gshift, Bshift, Ashift;
    int refcount;
    struct SDL_PixelFormat *next;
} SDL_PixelFormat;
#define SDL_PIXELFORMAT_INDEX8   0x13000801
#define SDL_PIXELFORMAT_RGB565   0x15151002
#define SDL_PIXELFORMAT_RGB888   0x16161804
#define SDL_PIXELFORMAT_ARGB8888 0x16362004
#define SDL_PIXELFORMAT_ABGR8888 0x16762004
#define SDL_PIXELFORMAT_RGB24    0x17101803
/* A format's type is the nibble at bit 24, and 1, 2 and 3 are the indexed ones; the nibble above
   it is 1 for every format that is not a FourCC. */
#define SDL_ISPIXELFORMAT_INDEXED(format) \\
    (((((format) >> 28) & 0x0F) == 1) && ((((format) >> 24) & 0x0F) >= 1) && ((((format) >> 24) & 0x0F) <= 3))
#define SDL_ALPHA_OPAQUE 255
#define SDL_ALPHA_TRANSPARENT 0
SDL_PixelFormat *SDL_AllocFormat(Uint32 pixel_format);
void SDL_FreeFormat(SDL_PixelFormat *format);
Uint32 SDL_MapRGB(const SDL_PixelFormat *format, Uint8 r, Uint8 g, Uint8 b);
const char *SDL_GetPixelFormatName(Uint32 format);
#endif
`;

const SDL_RECT = `
#ifndef _PRISM_SDL_RECT_H
#define _PRISM_SDL_RECT_H
typedef struct SDL_Rect { int x, y, w, h; } SDL_Rect;
#endif
`;

/*
 * SDL_Surface. `pixels`, `pitch`, `w` and `h` are read by the program itself -- OpenTyrian blits by
 * hand into them -- so the offsets here are load-bearing rather than decorative.
 */
const SDL_SURFACE = `
#ifndef _PRISM_SDL_SURFACE_H
#define _PRISM_SDL_SURFACE_H
#include <SDL_stdinc.h>
#include <SDL_pixels.h>
#include <SDL_rect.h>
typedef struct SDL_Surface {
    Uint32 flags;
    SDL_PixelFormat *format;
    int w, h, pitch;
    void *pixels;
    void *userdata;
    int locked;
    void *list_blitmap;
    SDL_Rect clip_rect;
    struct SDL_BlitMap *map;
    int refcount;
} SDL_Surface;
#define SDL_MUSTLOCK(S) (((S)->flags & 0x00000002) != 0)
typedef enum {
    SDL_BLENDMODE_NONE = 0x00000000, SDL_BLENDMODE_BLEND = 0x00000001,
    SDL_BLENDMODE_ADD = 0x00000002, SDL_BLENDMODE_MOD = 0x00000004, SDL_BLENDMODE_MUL = 0x00000008
} SDL_BlendMode;
/*
 * A stream of bytes as SDL reads one: SDL_rwops.h's structure, Linux's union, so that a program can
 * make its own (SDL_AllocRW) as Neverball's fs_rwops.c does. The streams SDL itself makes are
 * src/env/sdl2.js's; the functions below call a program's own through its pointers.
 */
#define RW_SEEK_SET 0
#define RW_SEEK_CUR 1
#define RW_SEEK_END 2
#define SDL_RWOPS_UNKNOWN 0U
typedef struct SDL_RWops {
    Sint64 (*size)(struct SDL_RWops *context);
    Sint64 (*seek)(struct SDL_RWops *context, Sint64 offset, int whence);
    size_t (*read)(struct SDL_RWops *context, void *ptr, size_t size, size_t maxnum);
    size_t (*write)(struct SDL_RWops *context, const void *ptr, size_t size, size_t num);
    int (*close)(struct SDL_RWops *context);
    Uint32 type;
    union {
        struct { SDL_bool autoclose; void *fp; } stdio;
        struct { Uint8 *base; Uint8 *here; Uint8 *stop; } mem;
        struct { void *data1; void *data2; } unknown;
    } hidden;
} SDL_RWops;
SDL_RWops *SDL_AllocRW(void);
void SDL_FreeRW(SDL_RWops *area);
Sint64 SDL_RWsize(SDL_RWops *context);
Sint64 SDL_RWseek(SDL_RWops *context, Sint64 offset, int whence);
SDL_RWops *SDL_RWFromConstMem(const void *mem, int size);
SDL_RWops *SDL_RWFromMem(void *mem, int size);
int SDL_RWclose(SDL_RWops *context);
size_t SDL_RWread(SDL_RWops *context, void *ptr, size_t size, size_t maxnum);
size_t SDL_RWwrite(SDL_RWops *context, const void *ptr, size_t size, size_t num);
Sint64 SDL_RWtell(SDL_RWops *context);
SDL_Surface *SDL_ConvertSurface(SDL_Surface *src, const SDL_PixelFormat *fmt, Uint32 flags);
int SDL_SaveBMP_RW(SDL_Surface *surface, SDL_RWops *dst, int freedst);
#define SDL_SaveBMP(surface, file) SDL_SaveBMP_RW(surface, SDL_RWFromFile(file, "wb"), 1)
SDL_bool SDL_SetClipRect(SDL_Surface *surface, const SDL_Rect *rect);
int SDL_SetSurfaceAlphaMod(SDL_Surface *surface, Uint8 alpha);
int SDL_SetSurfaceBlendMode(SDL_Surface *surface, SDL_BlendMode blendMode);
int SDL_GetSurfaceBlendMode(SDL_Surface *surface, SDL_BlendMode *blendMode);
int SDL_GetColorKey(SDL_Surface *surface, Uint32 *key);
int SDL_SetSurfacePalette(SDL_Surface *surface, SDL_Palette *palette);
int SDL_UpperBlitScaled(SDL_Surface *src, const SDL_Rect *srcrect, SDL_Surface *dst, SDL_Rect *dstrect);
#define SDL_BlitScaled SDL_UpperBlitScaled
SDL_Surface *SDL_CreateRGBSurface(Uint32 flags, int width, int height, int depth,
                                  Uint32 Rmask, Uint32 Gmask, Uint32 Bmask, Uint32 Amask);
void SDL_FreeSurface(SDL_Surface *surface);
int SDL_FillRect(SDL_Surface *dst, const SDL_Rect *rect, Uint32 color);
int SDL_UpperBlit(SDL_Surface *src, const SDL_Rect *srcrect, SDL_Surface *dst, SDL_Rect *dstrect);
#define SDL_BlitSurface SDL_UpperBlit
#endif
`;

const SDL_EVENTS = `
#ifndef _PRISM_SDL_EVENTS_H
#define _PRISM_SDL_EVENTS_H
#include <SDL_stdinc.h>
#include <SDL_scancode.h>
#include <SDL_keycode.h>
#include <SDL_rect.h>
typedef Sint32 SDL_Keycode;
typedef Uint16 SDL_Keymod;
typedef struct SDL_Keysym {
    SDL_Scancode scancode;
    SDL_Keycode sym;
    Uint16 mod;
    Uint32 unused;
} SDL_Keysym;
#define SDL_RELEASED 0
#define SDL_PRESSED  1
#define SDL_FIRSTEVENT        0
#define SDL_QUIT              0x100
#define SDL_APP_TERMINATING         0x101
#define SDL_APP_LOWMEMORY           0x102
#define SDL_APP_WILLENTERBACKGROUND 0x103
#define SDL_APP_DIDENTERBACKGROUND  0x104
#define SDL_APP_WILLENTERFOREGROUND 0x105
#define SDL_APP_DIDENTERFOREGROUND  0x106
#define SDL_WINDOWEVENT       0x200
#define SDL_KEYDOWN           0x300
#define SDL_KEYUP             0x301
#define SDL_TEXTEDITING       0x302
#define SDL_TEXTINPUT         0x303
#define SDL_MOUSEMOTION       0x400
#define SDL_MOUSEBUTTONDOWN   0x401
#define SDL_MOUSEBUTTONUP     0x402
#define SDL_MOUSEWHEEL        0x403
#define SDL_JOYAXISMOTION     0x600
#define SDL_JOYHATMOTION      0x602
#define SDL_JOYBUTTONDOWN     0x603
#define SDL_JOYBUTTONUP       0x604
#define SDL_JOYDEVICEADDED    0x605
#define SDL_JOYDEVICEREMOVED  0x606
#define SDL_CONTROLLERAXISMOTION    0x650
#define SDL_CONTROLLERBUTTONDOWN    0x651
#define SDL_CONTROLLERBUTTONUP      0x652
#define SDL_CONTROLLERDEVICEADDED   0x653
#define SDL_CONTROLLERDEVICEREMOVED 0x654
#define SDL_FINGERDOWN        0x700
#define SDL_FINGERUP          0x701
#define SDL_FINGERMOTION      0x702
#define SDL_RENDER_TARGETS_RESET 0x2000
#define SDL_RENDER_DEVICE_RESET  0x2001
#define SDL_USEREVENT         0x8000
#define SDL_LASTEVENT         0xFFFF
#define SDL_WINDOWEVENT_EXPOSED       3
#define SDL_WINDOWEVENT_MOVED         4
#define SDL_WINDOWEVENT_SIZE_CHANGED  6
#define SDL_WINDOWEVENT_RESTORED      9
#define SDL_WINDOWEVENT_RESIZED       5
#define SDL_WINDOWEVENT_FOCUS_GAINED 12
#define SDL_WINDOWEVENT_FOCUS_LOST   13
#define SDL_WINDOWEVENT_SHOWN         1
#define SDL_WINDOWEVENT_HIDDEN        2
#define SDL_WINDOWEVENT_MINIMIZED     7
#define SDL_WINDOWEVENT_MAXIMIZED     8
#define SDL_WINDOWEVENT_ENTER        10
#define SDL_WINDOWEVENT_LEAVE        11
#define SDL_WINDOWEVENT_CLOSE        14
#define SDL_WINDOWEVENT_TAKE_FOCUS   15
#define SDL_IGNORE 0
#define SDL_DISABLE 0
#define SDL_ENABLE 1
#define SDL_BUTTON(X)     (1 << ((X) - 1))
#define SDL_BUTTON_LEFT   1
#define SDL_BUTTON_MIDDLE 2
#define SDL_BUTTON_RIGHT  3
#define SDL_BUTTON_X1     4
#define SDL_BUTTON_X2     5
/* The mouse ID touch events carry (SDL_touch.h): ((Uint32)-1). */
#define SDL_TOUCH_MOUSEID ((Uint32)-1)
#define SDL_BUTTON_LMASK  SDL_BUTTON(SDL_BUTTON_LEFT)
#define SDL_BUTTON_MMASK  SDL_BUTTON(SDL_BUTTON_MIDDLE)
#define SDL_BUTTON_RMASK  SDL_BUTTON(SDL_BUTTON_RIGHT)
typedef struct { Uint32 type, timestamp, windowID; Uint8 state, repeat, padding2, padding3;
                 SDL_Keysym keysym; } SDL_KeyboardEvent;
typedef struct { Uint32 type, timestamp, windowID; Uint8 event, padding1, padding2, padding3;
                 Sint32 data1, data2; } SDL_WindowEvent;
typedef struct { Uint32 type, timestamp, windowID, which; Uint32 state;
                 Sint32 x, y, xrel, yrel; } SDL_MouseMotionEvent;
typedef struct { Uint32 type, timestamp, windowID, which; Uint8 button, state, clicks, padding1;
                 Sint32 x, y; } SDL_MouseButtonEvent;
typedef struct { Uint32 type, timestamp, windowID; char text[32]; } SDL_TextInputEvent;
typedef Sint32 SDL_JoystickID;
typedef struct { Uint32 type, timestamp, windowID, which; Sint32 x, y; Uint32 direction;
                 float preciseX, preciseY; Sint32 mouseX, mouseY; } SDL_MouseWheelEvent;
typedef struct { Uint32 type, timestamp; SDL_JoystickID which; Uint8 axis, padding1, padding2, padding3;
                 Sint16 value; Uint16 padding4; } SDL_JoyAxisEvent;
typedef struct { Uint32 type, timestamp; SDL_JoystickID which;
                 Uint8 button, state, padding1, padding2; } SDL_JoyButtonEvent;
typedef struct { Uint32 type, timestamp; SDL_JoystickID which;
                 Uint8 hat, value, padding1, padding2; } SDL_JoyHatEvent;
typedef struct { Uint32 type, timestamp; Sint32 which; } SDL_JoyDeviceEvent;
typedef struct { Uint32 type, timestamp; SDL_JoystickID which; Uint8 axis, padding1, padding2, padding3;
                 Sint16 value; Uint16 padding4; } SDL_ControllerAxisEvent;
typedef struct { Uint32 type, timestamp; SDL_JoystickID which;
                 Uint8 button, state, padding1, padding2; } SDL_ControllerButtonEvent;
typedef struct { Uint32 type, timestamp; Sint32 which; } SDL_ControllerDeviceEvent;
/* SDL_touch.h and SDL_events.h (2.26): FreeCiv's sdl2 client handles them; this host has no touch device and sends none. */
typedef Sint64 SDL_TouchID;
typedef Sint64 SDL_FingerID;
typedef struct { Uint32 type, timestamp; SDL_TouchID touchId; SDL_FingerID fingerId;
                 float x, y, dx, dy, pressure; Uint32 windowID; } SDL_TouchFingerEvent;
typedef struct { Uint32 type, timestamp, windowID; Sint32 code; void *data1, *data2; } SDL_UserEvent;
typedef union SDL_Event {
    Uint32 type;
    SDL_KeyboardEvent key;
    SDL_WindowEvent window;
    SDL_MouseMotionEvent motion;
    SDL_MouseButtonEvent button;
    SDL_MouseWheelEvent wheel;
    SDL_TextInputEvent text;
    SDL_JoyAxisEvent jaxis;
    SDL_JoyButtonEvent jbutton;
    SDL_JoyHatEvent jhat;
    SDL_JoyDeviceEvent jdevice;
    SDL_ControllerAxisEvent caxis;
    SDL_ControllerButtonEvent cbutton;
    SDL_ControllerDeviceEvent cdevice;
    SDL_TouchFingerEvent tfinger;
    SDL_UserEvent user;
    Uint8 padding[56];
} SDL_Event;
const Uint8 *SDL_GetKeyboardState(int *numkeys);
void SDL_SetTextInputRect(const SDL_Rect *rect);
int SDL_PollEvent(SDL_Event *event);
void SDL_PumpEvents(void);
void SDL_FlushEvents(Uint32 minType, Uint32 maxType);
int SDL_PushEvent(SDL_Event *event);
/* SDL_events.h: the filter every event passes before it is queued. */
typedef int (*SDL_EventFilter)(void *userdata, SDL_Event *event);
void SDL_SetEventFilter(SDL_EventFilter filter, void *userdata);
SDL_bool SDL_GetEventFilter(SDL_EventFilter *filter, void **userdata);
Uint32 SDL_RegisterEvents(int numevents);
void SDL_StartTextInput(void);
SDL_bool SDL_IsTextInputActive(void);
void SDL_StopTextInput(void);
const char *SDL_GetScancodeName(SDL_Scancode scancode);
SDL_Scancode SDL_GetScancodeFromName(const char *name);
#endif
`;

const SDL_VIDEO = `
#ifndef _PRISM_SDL_VIDEO_H
#define _PRISM_SDL_VIDEO_H
#include <SDL_stdinc.h>
#include <SDL_rect.h>
#include <SDL_surface.h>
typedef struct SDL_Window SDL_Window;
typedef struct SDL_Renderer SDL_Renderer;
typedef struct SDL_Texture SDL_Texture;
#define SDL_WINDOWPOS_CENTERED 0x2FFF0000
#define SDL_WINDOWPOS_UNDEFINED 0x1FFF0000
#define SDL_WINDOW_ALLOW_HIGHDPI 0x00002000
/* OpenGL (src/env/sdl2gl.js, which a target names beside gl): SDL_video.h's values. */
#define SDL_WINDOW_FULLSCREEN 0x00000001
#define SDL_WINDOW_OPENGL 0x00000002
#define SDL_WINDOW_SHOWN 0x00000004
#define SDL_WINDOW_BORDERLESS 0x00000010
/* SDL_video.h makes the flags an enum, SDL_WindowFlags; here they are the macros above, and the type is
   the 32-bit integer that enum is laid out as (Dear ImGui casts to it: (SDL_WindowFlags)(SDL_WINDOW_OPENGL | ...)). */
typedef Uint32 SDL_WindowFlags;
#define SDL_WINDOW_MINIMIZED 0x00000040
#define SDL_WINDOW_MAXIMIZED 0x00000080
#define SDL_WINDOW_INPUT_FOCUS 0x00000200
#define SDL_WINDOW_MOUSE_FOCUS 0x00000400
#define SDL_WINDOW_VULKAN 0x10000000
#define SDL_WINDOW_METAL 0x20000000
void SDL_GetWindowPosition(SDL_Window *window, int *x, int *y);
/* The video driver's name: "prism", the page -- which is not one SDL's own list knows. */
const char *SDL_GetCurrentVideoDriver(void);
int SDL_GetDisplayDPI(int displayIndex, float *ddpi, float *hdpi, float *vdpi);
/* SDL_mouse.h: the cursor, global state and capture; SDL_clipboard.h; SDL_misc.h. */
typedef struct SDL_Cursor SDL_Cursor;
typedef enum {
    SDL_SYSTEM_CURSOR_ARROW, SDL_SYSTEM_CURSOR_IBEAM, SDL_SYSTEM_CURSOR_WAIT, SDL_SYSTEM_CURSOR_CROSSHAIR,
    SDL_SYSTEM_CURSOR_WAITARROW, SDL_SYSTEM_CURSOR_SIZENWSE, SDL_SYSTEM_CURSOR_SIZENESW, SDL_SYSTEM_CURSOR_SIZEWE,
    SDL_SYSTEM_CURSOR_SIZENS, SDL_SYSTEM_CURSOR_SIZEALL, SDL_SYSTEM_CURSOR_NO, SDL_SYSTEM_CURSOR_HAND,
    SDL_NUM_SYSTEM_CURSORS
} SDL_SystemCursor;
SDL_Cursor *SDL_CreateSystemCursor(SDL_SystemCursor id);
void SDL_SetCursor(SDL_Cursor *cursor);
SDL_Cursor *SDL_GetCursor(void);
SDL_Cursor *SDL_CreateCursor(const Uint8 *data, const Uint8 *mask, int w, int h, int hot_x, int hot_y);
SDL_Cursor *SDL_CreateColorCursor(SDL_Surface *surface, int hot_x, int hot_y);
void SDL_FreeCursor(SDL_Cursor *cursor);
Uint32 SDL_GetGlobalMouseState(int *x, int *y);
int SDL_CaptureMouse(SDL_bool enabled);
SDL_Window *SDL_GetKeyboardFocus(void);
SDL_Window *SDL_GetMouseFocus(void);
int SDL_SetClipboardText(const char *text);
char *SDL_GetClipboardText(void);
SDL_bool SDL_HasClipboardText(void);
int SDL_OpenURL(const char *url);
#define SDL_WINDOWPOS_CENTERED_DISPLAY(X) (0x2FFF0000u | (X))
#define SDL_WINDOWPOS_UNDEFINED_DISPLAY(X) (0x1FFF0000u | (X))
typedef void *SDL_GLContext;
typedef enum {
    SDL_GL_RED_SIZE, SDL_GL_GREEN_SIZE, SDL_GL_BLUE_SIZE, SDL_GL_ALPHA_SIZE, SDL_GL_BUFFER_SIZE,
    SDL_GL_DOUBLEBUFFER, SDL_GL_DEPTH_SIZE, SDL_GL_STENCIL_SIZE, SDL_GL_ACCUM_RED_SIZE,
    SDL_GL_ACCUM_GREEN_SIZE, SDL_GL_ACCUM_BLUE_SIZE, SDL_GL_ACCUM_ALPHA_SIZE, SDL_GL_STEREO,
    SDL_GL_MULTISAMPLEBUFFERS, SDL_GL_MULTISAMPLESAMPLES, SDL_GL_ACCELERATED_VISUAL,
    SDL_GL_RETAINED_BACKING, SDL_GL_CONTEXT_MAJOR_VERSION, SDL_GL_CONTEXT_MINOR_VERSION,
    SDL_GL_CONTEXT_EGL, SDL_GL_CONTEXT_FLAGS, SDL_GL_CONTEXT_PROFILE_MASK,
    SDL_GL_SHARE_WITH_CURRENT_CONTEXT, SDL_GL_FRAMEBUFFER_SRGB_CAPABLE,
    SDL_GL_CONTEXT_RELEASE_BEHAVIOR, SDL_GL_CONTEXT_RESET_NOTIFICATION, SDL_GL_CONTEXT_NO_ERROR,
    SDL_GL_FLOATBUFFERS
} SDL_GLattr;
/* SDL_video.h's SDL_GLprofile and SDL_GLcontextFlag. */
typedef enum { SDL_GL_CONTEXT_PROFILE_CORE = 0x0001, SDL_GL_CONTEXT_PROFILE_COMPATIBILITY = 0x0002, SDL_GL_CONTEXT_PROFILE_ES = 0x0004 } SDL_GLprofile;
typedef enum { SDL_GL_CONTEXT_DEBUG_FLAG = 0x0001, SDL_GL_CONTEXT_FORWARD_COMPATIBLE_FLAG = 0x0002, SDL_GL_CONTEXT_ROBUST_ACCESS_FLAG = 0x0004, SDL_GL_CONTEXT_RESET_ISOLATION_FLAG = 0x0008 } SDL_GLcontextFlag;
int SDL_GL_LoadLibrary(const char *path);
void *SDL_GL_GetProcAddress(const char *proc);
void SDL_GL_UnloadLibrary(void);
SDL_bool SDL_GL_ExtensionSupported(const char *extension);
void SDL_GL_ResetAttributes(void);
int SDL_GL_SetAttribute(SDL_GLattr attr, int value);
int SDL_GL_GetAttribute(SDL_GLattr attr, int *value);
SDL_GLContext SDL_GL_CreateContext(SDL_Window *window);
int SDL_GL_MakeCurrent(SDL_Window *window, SDL_GLContext context);
SDL_Window *SDL_GL_GetCurrentWindow(void);
SDL_GLContext SDL_GL_GetCurrentContext(void);
int SDL_GL_SetSwapInterval(int interval);
int SDL_GL_GetSwapInterval(void);
void SDL_GL_SwapWindow(SDL_Window *window);
void SDL_GL_DeleteContext(SDL_GLContext context);
#define SDL_RENDERER_SOFTWARE 0x00000001
#define SDL_RENDERER_TARGETTEXTURE 0x00000008
#define SDL_TEXTUREACCESS_TARGET 2
typedef struct SDL_RendererInfo {
    const char *name;
    Uint32 flags;
    Uint32 num_texture_formats;
    Uint32 texture_formats[16];
    int max_texture_width;
    int max_texture_height;
} SDL_RendererInfo;
int SDL_GetRendererInfo(SDL_Renderer *renderer, SDL_RendererInfo *info);
int SDL_GetRendererOutputSize(SDL_Renderer *renderer, int *w, int *h);
void SDL_RenderGetLogicalSize(SDL_Renderer *renderer, int *w, int *h);
void SDL_RenderGetScale(SDL_Renderer *renderer, float *scaleX, float *scaleY);
void SDL_RenderGetViewport(SDL_Renderer *renderer, SDL_Rect *rect);
int SDL_RenderSetIntegerScale(SDL_Renderer *renderer, SDL_bool enable);
int SDL_SetRenderTarget(SDL_Renderer *renderer, SDL_Texture *texture);
Uint32 SDL_GetWindowFlags(SDL_Window *window);
void SDL_GL_GetDrawableSize(SDL_Window *window, int *w, int *h);
typedef struct {
    Uint32 format;
    int w;
    int h;
    int refresh_rate;
    void *driverdata;
} SDL_DisplayMode;
int SDL_GetDesktopDisplayMode(int displayIndex, SDL_DisplayMode *mode);
int SDL_GetNumDisplayModes(int displayIndex);
int SDL_GetDisplayMode(int displayIndex, int modeIndex, SDL_DisplayMode *mode);
int SDL_GetWindowDisplayMode(SDL_Window *window, SDL_DisplayMode *mode);
const char *SDL_GetDisplayName(int displayIndex);
Uint32 SDL_GetWindowID(SDL_Window *window);
SDL_bool SDL_GetRelativeMouseMode(void);
Uint32 SDL_GetRelativeMouseState(int *x, int *y);
void SDL_SetWindowGrab(SDL_Window *window, SDL_bool grabbed);
void SDL_WarpMouseInWindow(SDL_Window *window, int x, int y);
#define SDL_WINDOW_FULLSCREEN_DESKTOP 0x00001001
#define SDL_WINDOW_HIDDEN     0x00000008
#define SDL_WINDOW_RESIZABLE  0x00000020
#define SDL_TEXTUREACCESS_STREAMING 1
#define SDL_RENDERER_ACCELERATED 0x00000002
#define SDL_RENDERER_PRESENTVSYNC 0x00000004
SDL_Window *SDL_CreateWindow(const char *title, int x, int y, int w, int h, Uint32 flags);
void SDL_DestroyWindow(SDL_Window *window);
void SDL_ShowWindow(SDL_Window *window);
void SDL_SetWindowSize(SDL_Window *window, int w, int h);
void SDL_SetWindowPosition(SDL_Window *window, int x, int y);
int SDL_SetWindowFullscreen(SDL_Window *window, Uint32 flags);
void SDL_GetWindowSize(SDL_Window *window, int *w, int *h);
int SDL_GetWindowDisplayIndex(SDL_Window *window);
int SDL_GetNumVideoDisplays(void);
int SDL_GetDisplayBounds(int displayIndex, SDL_Rect *rect);
SDL_Renderer *SDL_CreateRenderer(SDL_Window *window, int index, Uint32 flags);
void SDL_DestroyRenderer(SDL_Renderer *renderer);
int SDL_RenderClear(SDL_Renderer *renderer);
int SDL_RenderCopy(SDL_Renderer *renderer, SDL_Texture *texture,
                   const SDL_Rect *srcrect, const SDL_Rect *dstrect);
void SDL_RenderPresent(SDL_Renderer *renderer);
int SDL_SetRenderDrawColor(SDL_Renderer *renderer, Uint8 r, Uint8 g, Uint8 b, Uint8 a);
SDL_Texture *SDL_CreateTexture(SDL_Renderer *renderer, Uint32 format, int access, int w, int h);
void SDL_DestroyTexture(SDL_Texture *texture);
int SDL_QueryTexture(SDL_Texture *texture, Uint32 *format, int *access, int *w, int *h);
int SDL_LockTexture(SDL_Texture *texture, const SDL_Rect *rect, void **pixels, int *pitch);
void SDL_UnlockTexture(SDL_Texture *texture);

/*
 * What Jump 'n Bump's SDL 2 port asks for beyond OpenTyrian's needs. Two groups, and the split is
 * worth seeing: SDL_CreateWindowAndRenderer, SDL_RenderSetLogicalSize, SDL_UpdateTexture,
 * SDL_ConvertSurfaceFormat, SDL_SetPaletteColors, SDL_SetWindowTitle and SDL_SetWindowIcon are
 * SDL2's own, while SDL_LockSurface, SDL_UnlockSurface, SDL_SetColorKey, SDL_MapRGBA,
 * SDL_GetMouseState, SDL_LockAudio and SDL_UnlockAudio are names SDL2 KEPT from 1.2 -- which is
 * exactly why the two versions cannot share one table: same name, and here the same meaning, but
 * the structs behind them differ.
 *
 * Signatures read from the real SDL2 headers in the oracle container, not recalled.
 */
int SDL_CreateWindowAndRenderer(int width, int height, Uint32 window_flags,
                                SDL_Window **window, SDL_Renderer **renderer);
int SDL_RenderSetLogicalSize(SDL_Renderer *renderer, int w, int h);
int SDL_UpdateTexture(SDL_Texture *texture, const SDL_Rect *rect, const void *pixels, int pitch);
void SDL_SetWindowTitle(SDL_Window *window, const char *title);
void SDL_SetWindowIcon(SDL_Window *window, SDL_Surface *icon);
SDL_Surface *SDL_ConvertSurfaceFormat(SDL_Surface *src, Uint32 pixel_format, Uint32 flags);
int SDL_SetPaletteColors(SDL_Palette *palette, const SDL_Color *colors,
                         int firstcolor, int ncolors);

/* SDL2 keeps SDL_SWSURFACE defined as 0 for source compatibility; this port still passes it. */
#define SDL_SWSURFACE 0

int SDL_LockSurface(SDL_Surface *surface);
void SDL_UnlockSurface(SDL_Surface *surface);
int SDL_SetColorKey(SDL_Surface *surface, int flag, Uint32 key);
Uint32 SDL_MapRGBA(const SDL_PixelFormat *format, Uint8 r, Uint8 g, Uint8 b, Uint8 a);
void SDL_GetRGB(Uint32 pixel, const SDL_PixelFormat *format, Uint8 *r, Uint8 *g, Uint8 *b);
void SDL_GetRGBA(Uint32 pixel, const SDL_PixelFormat *format, Uint8 *r, Uint8 *g, Uint8 *b, Uint8 *a);
Uint32 SDL_GetMouseState(int *x, int *y);
void SDL_LockAudio(void);
void SDL_UnlockAudio(void);
int SDL_ShowCursor(int toggle);
int SDL_SetRelativeMouseMode(SDL_bool enabled);
#endif
`;

const SDL_AUDIO = `
#ifndef _PRISM_SDL_AUDIO_H
#define _PRISM_SDL_AUDIO_H
#include <SDL_stdinc.h>
typedef Uint16 SDL_AudioFormat;
typedef Uint32 SDL_AudioDeviceID;
#define AUDIO_U8     0x0008
#define AUDIO_S8     0x8008
#define AUDIO_S16LSB 0x8010
#define AUDIO_S16SYS AUDIO_S16LSB
typedef enum { SDL_AUDIO_STOPPED = 0, SDL_AUDIO_PLAYING, SDL_AUDIO_PAUSED } SDL_AudioStatus;
#define SDL_AUDIO_ALLOW_FREQUENCY_CHANGE 0x00000001
#define SDL_AUDIO_ALLOW_FORMAT_CHANGE    0x00000002
#define SDL_AUDIO_ALLOW_CHANNELS_CHANGE  0x00000004
#define SDL_AUDIO_ALLOW_SAMPLES_CHANGE   0x00000008
typedef void (*SDL_AudioCallback)(void *userdata, Uint8 *stream, int len);
typedef struct SDL_AudioSpec {
    int freq;
    SDL_AudioFormat format;
    Uint8 channels, silence;
    Uint16 samples, padding;
    Uint32 size;
    SDL_AudioCallback callback;
    void *userdata;
} SDL_AudioSpec;
struct SDL_AudioCVT;
typedef void (*SDL_AudioFilter)(struct SDL_AudioCVT *cvt, SDL_AudioFormat format);
/*
 * SDL declares this one PACKED, and says why in its own header: the struct is part of the ABI and
 * must not grow. Reproduced rather than tidied, because the program declares one on its stack.
 */
#pragma pack(push, 1)
typedef struct SDL_AudioCVT {
    int needed;
    SDL_AudioFormat src_format, dst_format;
    double rate_incr;
    Uint8 *buf;
    int len, len_cvt, len_mult;
    double len_ratio;
    SDL_AudioFilter filters[10];
    int filter_index;
} SDL_AudioCVT;
#pragma pack(pop)
SDL_AudioDeviceID SDL_OpenAudioDevice(const char *device, int iscapture,
                                      const SDL_AudioSpec *desired, SDL_AudioSpec *obtained,
                                      int allowed_changes);
void SDL_CloseAudioDevice(SDL_AudioDeviceID dev);
void SDL_PauseAudioDevice(SDL_AudioDeviceID dev, int pause_on);
void SDL_LockAudioDevice(SDL_AudioDeviceID dev);
void SDL_UnlockAudioDevice(SDL_AudioDeviceID dev);
int SDL_OpenAudio(SDL_AudioSpec *desired, SDL_AudioSpec *obtained);
void SDL_CloseAudio(void);
void SDL_PauseAudio(int pause_on);
SDL_AudioStatus SDL_GetAudioStatus(void);
int SDL_BuildAudioCVT(SDL_AudioCVT *cvt, SDL_AudioFormat src_format, Uint8 src_channels, int src_rate,
                      SDL_AudioFormat dst_format, Uint8 dst_channels, int dst_rate);
int SDL_ConvertAudio(SDL_AudioCVT *cvt);
#endif
`;

const SDL_JOYSTICK = `
#ifndef _PRISM_SDL_JOYSTICK_H
#define _PRISM_SDL_JOYSTICK_H
#include <SDL_stdinc.h>
#include <SDL_surface.h>
typedef struct _SDL_Joystick SDL_Joystick;
#define SDL_HAT_CENTERED 0x00
#define SDL_HAT_UP       0x01
#define SDL_HAT_RIGHT    0x02
#define SDL_HAT_DOWN     0x04
#define SDL_HAT_LEFT     0x08
#define SDL_HAT_RIGHTUP   (SDL_HAT_RIGHT|SDL_HAT_UP)
#define SDL_HAT_RIGHTDOWN (SDL_HAT_RIGHT|SDL_HAT_DOWN)
#define SDL_HAT_LEFTUP    (SDL_HAT_LEFT|SDL_HAT_UP)
#define SDL_HAT_LEFTDOWN  (SDL_HAT_LEFT|SDL_HAT_DOWN)
typedef enum {
    SDL_JOYSTICK_POWER_UNKNOWN = -1, SDL_JOYSTICK_POWER_EMPTY, SDL_JOYSTICK_POWER_LOW, SDL_JOYSTICK_POWER_MEDIUM,
    SDL_JOYSTICK_POWER_FULL, SDL_JOYSTICK_POWER_WIRED, SDL_JOYSTICK_POWER_MAX
} SDL_JoystickPowerLevel;
int SDL_NumJoysticks(void);
Sint32 SDL_JoystickInstanceID(SDL_Joystick *joystick);
SDL_JoystickPowerLevel SDL_JoystickCurrentPowerLevel(SDL_Joystick *joystick);
SDL_Joystick *SDL_JoystickOpen(int device_index);
void SDL_JoystickClose(SDL_Joystick *joystick);
const char *SDL_JoystickName(SDL_Joystick *joystick);
int SDL_JoystickNumAxes(SDL_Joystick *joystick);
int SDL_JoystickNumButtons(SDL_Joystick *joystick);
int SDL_JoystickNumHats(SDL_Joystick *joystick);
Sint16 SDL_JoystickGetAxis(SDL_Joystick *joystick, int axis);
Uint8 SDL_JoystickGetButton(SDL_Joystick *joystick, int button);
Uint8 SDL_JoystickGetHat(SDL_Joystick *joystick, int hat);
void SDL_JoystickUpdate(void);
int SDL_JoystickEventState(int state);
int SDL_JoystickRumble(SDL_Joystick *joystick, Uint16 low_frequency_rumble, Uint16 high_frequency_rumble, Uint32 duration_ms);

/* Game controllers and force feedback: there are none, and each of these says so. */
typedef struct _SDL_GameController SDL_GameController;
typedef struct _SDL_Haptic SDL_Haptic;
typedef enum {
    SDL_CONTROLLER_AXIS_INVALID = -1, SDL_CONTROLLER_AXIS_LEFTX, SDL_CONTROLLER_AXIS_LEFTY,
    SDL_CONTROLLER_AXIS_RIGHTX, SDL_CONTROLLER_AXIS_RIGHTY, SDL_CONTROLLER_AXIS_TRIGGERLEFT,
    SDL_CONTROLLER_AXIS_TRIGGERRIGHT, SDL_CONTROLLER_AXIS_MAX
} SDL_GameControllerAxis;
typedef enum {
    SDL_CONTROLLER_BUTTON_INVALID = -1, SDL_CONTROLLER_BUTTON_A, SDL_CONTROLLER_BUTTON_B,
    SDL_CONTROLLER_BUTTON_X, SDL_CONTROLLER_BUTTON_Y, SDL_CONTROLLER_BUTTON_BACK,
    SDL_CONTROLLER_BUTTON_GUIDE, SDL_CONTROLLER_BUTTON_START, SDL_CONTROLLER_BUTTON_LEFTSTICK,
    SDL_CONTROLLER_BUTTON_RIGHTSTICK, SDL_CONTROLLER_BUTTON_LEFTSHOULDER,
    SDL_CONTROLLER_BUTTON_RIGHTSHOULDER, SDL_CONTROLLER_BUTTON_DPAD_UP,
    SDL_CONTROLLER_BUTTON_DPAD_DOWN, SDL_CONTROLLER_BUTTON_DPAD_LEFT, SDL_CONTROLLER_BUTTON_DPAD_RIGHT,
    SDL_CONTROLLER_BUTTON_MISC1, SDL_CONTROLLER_BUTTON_PADDLE1, SDL_CONTROLLER_BUTTON_PADDLE2,
    SDL_CONTROLLER_BUTTON_PADDLE3, SDL_CONTROLLER_BUTTON_PADDLE4, SDL_CONTROLLER_BUTTON_TOUCHPAD,
    SDL_CONTROLLER_BUTTON_MAX
} SDL_GameControllerButton;
SDL_bool SDL_IsGameController(int joystick_index);
SDL_GameController *SDL_GameControllerOpen(int joystick_index);
void SDL_GameControllerClose(SDL_GameController *gamecontroller);
SDL_GameController *SDL_GameControllerFromInstanceID(Sint32 joyid);
int SDL_GameControllerRumble(SDL_GameController *gamecontroller, Uint16 low_frequency_rumble, Uint16 high_frequency_rumble, Uint32 duration_ms);
int SDL_GameControllerAddMapping(const char *mappingString);
int SDL_GameControllerAddMappingsFromRW(SDL_RWops *rw, int freerw);
SDL_RWops *SDL_RWFromFile(const char *file, const char *mode);
#define SDL_GameControllerAddMappingsFromFile(file) SDL_GameControllerAddMappingsFromRW(SDL_RWFromFile(file, "rb"), 1)
SDL_Joystick *SDL_GameControllerGetJoystick(SDL_GameController *gamecontroller);
char *SDL_GameControllerMapping(SDL_GameController *gamecontroller);
const char *SDL_GameControllerName(SDL_GameController *gamecontroller);
SDL_Haptic *SDL_HapticOpen(int device_index);
SDL_Haptic *SDL_HapticOpenFromJoystick(SDL_Joystick *joystick);
void SDL_HapticClose(SDL_Haptic *haptic);
int SDL_HapticSetAutocenter(SDL_Haptic *haptic, int autocenter);
int SDL_HapticRumbleInit(SDL_Haptic *haptic);
int SDL_HapticRumblePlay(SDL_Haptic *haptic, float strength, Uint32 length);
Sint16 SDL_GameControllerGetAxis(SDL_GameController *gamecontroller, SDL_GameControllerAxis axis);
Uint8 SDL_GameControllerGetButton(SDL_GameController *gamecontroller, SDL_GameControllerButton button);
#endif
`;

const SDL_LOG = `
#ifndef _PRISM_SDL_LOG_H
#define _PRISM_SDL_LOG_H
#include <SDL_stdinc.h>
#define SDL_LOG_CATEGORY_APPLICATION 0
typedef enum {
    SDL_LOG_PRIORITY_VERBOSE = 1, SDL_LOG_PRIORITY_DEBUG, SDL_LOG_PRIORITY_INFO,
    SDL_LOG_PRIORITY_WARN, SDL_LOG_PRIORITY_ERROR, SDL_LOG_PRIORITY_CRITICAL
} SDL_LogPriority;
void SDL_Log(const char *fmt, ...);
void SDL_LogDebug(int category, const char *fmt, ...);
void SDL_LogWarn(int category, const char *fmt, ...);
void SDL_LogError(int category, const char *fmt, ...);
void SDL_LogMessageV(int category, SDL_LogPriority priority, const char *fmt, va_list ap);
void SDL_LogSetPriority(int category, SDL_LogPriority priority);
#define SDL_PRINTF_FORMAT_STRING
#define SDL_PRINTF_VARARG_FUNC(fmtargnumber)
#endif
`;

const SDL_MAIN = `
#ifndef _PRISM_SDL_H
#define _PRISM_SDL_H
#include <SDL_stdinc.h>
#include <SDL_endian.h>
#include <SDL_scancode.h>
#include <SDL_keycode.h>
#include <SDL_pixels.h>
#include <SDL_rect.h>
#include <SDL_surface.h>
#include <SDL_events.h>
#include <SDL_video.h>
#include <SDL_audio.h>
#include <SDL_joystick.h>
#include <SDL_log.h>
#define SDL_INIT_TIMER    0x00000001u
#define SDL_INIT_AUDIO    0x00000010u
#define SDL_INIT_VIDEO    0x00000020u
#define SDL_INIT_JOYSTICK 0x00000200u
#define SDL_INIT_HAPTIC   0x00001000u
#define SDL_INIT_GAMECONTROLLER 0x00002000u
#define SDL_INIT_EVENTS   0x00004000u
#define SDL_INIT_SENSOR   0x00008000u
#define SDL_INIT_EVERYTHING (SDL_INIT_TIMER | SDL_INIT_AUDIO | SDL_INIT_VIDEO | SDL_INIT_EVENTS | \\
    SDL_INIT_JOYSTICK | SDL_INIT_HAPTIC | SDL_INIT_GAMECONTROLLER | SDL_INIT_SENSOR)
#define SDL_INIT_NOPARACHUTE 0x00100000u
#define SDL_MESSAGEBOX_ERROR 0x00000010
#define SDL_HINT_RENDER_SCALE_QUALITY "SDL_RENDER_SCALE_QUALITY"
#define SDL_HINT_GAMECONTROLLERCONFIG "SDL_GAMECONTROLLERCONFIG"
#define SDL_HINT_ORIENTATIONS "SDL_IOS_ORIENTATIONS"
#define SDL_HINT_TOUCH_MOUSE_EVENTS "SDL_TOUCH_MOUSE_EVENTS"
#define SDL_HINT_RENDER_VSYNC "SDL_RENDER_VSYNC"
#define SDL_HINT_IME_SHOW_UI "SDL_IME_SHOW_UI"
#define SDL_HINT_MOUSE_RELATIVE_SYSTEM_SCALE "SDL_MOUSE_RELATIVE_SYSTEM_SCALE"
#define SDL_HINT_MOUSE_AUTO_CAPTURE "SDL_MOUSE_AUTO_CAPTURE"
#define SDL_HINT_MOUSE_FOCUS_CLICKTHROUGH "SDL_MOUSE_FOCUS_CLICKTHROUGH"
/* The compiled-against version. OpenTyrian tests it with SDL_VERSION_ATLEAST. */
#define SDL_MAJOR_VERSION 2
#define SDL_MINOR_VERSION 0
#define SDL_PATCHLEVEL    22
#define SDL_VERSIONNUM(X, Y, Z) ((X) * 1000 + (Y) * 100 + (Z))
#define SDL_COMPILEDVERSION SDL_VERSIONNUM(SDL_MAJOR_VERSION, SDL_MINOR_VERSION, SDL_PATCHLEVEL)
#define SDL_VERSION_ATLEAST(X, Y, Z) (SDL_COMPILEDVERSION >= SDL_VERSIONNUM(X, Y, Z))
typedef struct SDL_version { Uint8 major, minor, patch; } SDL_version;
#define SDL_VERSION(x) { (x)->major = SDL_MAJOR_VERSION; (x)->minor = SDL_MINOR_VERSION; (x)->patch = SDL_PATCHLEVEL; }
void SDL_GetVersion(SDL_version *ver);
Uint32 SDL_WasInit(Uint32 flags);
int SDL_SetError(const char *fmt, ...);
#define SDL_OutOfMemory() SDL_SetError("Out of memory")
#define SDL_QUERY -1
#define SDL_IGNORE 0
#define SDL_DISABLE 0
#define SDL_ENABLE 1
Uint8 SDL_EventState(Uint32 type, int state);
const char *SDL_GetKeyName(SDL_Keycode key);
SDL_Keycode SDL_GetKeyFromName(const char *name);
typedef int SDL_TimerID;
typedef Uint32 (*SDL_TimerCallback)(Uint32 interval, void *param);
SDL_TimerID SDL_AddTimer(Uint32 interval, SDL_TimerCallback callback, void *param);
SDL_bool SDL_RemoveTimer(SDL_TimerID id);
Uint64 SDL_GetPerformanceCounter(void);
Uint64 SDL_GetPerformanceFrequency(void);
int SDL_Init(Uint32 flags);
int SDL_InitSubSystem(Uint32 flags);
void SDL_QuitSubSystem(Uint32 flags);
void SDL_Quit(void);
const char *SDL_GetError(void);
Uint32 SDL_GetTicks(void);
void SDL_Delay(Uint32 ms);
SDL_bool SDL_SetHint(const char *name, const char *value);
int SDL_ShowSimpleMessageBox(Uint32 flags, const char *title, const char *message,
                             SDL_Window *window);

/*
 * What a program that composes its frame with the renderer asks for (Brogue CE: a tile atlas, fills, colour
 * modulation) -- src/env/sdl2-render.js -- and the rest of Brogue's platform layer. Prototypes from SDL 2.30.12's
 * own headers, in Brogue's source archive.
 */
int SDL_GetRenderDrawColor(SDL_Renderer *renderer, Uint8 *r, Uint8 *g, Uint8 *b, Uint8 *a);
int SDL_SetRenderDrawBlendMode(SDL_Renderer *renderer, SDL_BlendMode blendMode);
int SDL_GetRenderDrawBlendMode(SDL_Renderer *renderer, SDL_BlendMode *blendMode);
int SDL_RenderFillRect(SDL_Renderer *renderer, const SDL_Rect *rect);
int SDL_RenderFillRects(SDL_Renderer *renderer, const SDL_Rect *rects, int count);
int SDL_SetTextureColorMod(SDL_Texture *texture, Uint8 r, Uint8 g, Uint8 b);
int SDL_GetTextureColorMod(SDL_Texture *texture, Uint8 *r, Uint8 *g, Uint8 *b);
int SDL_SetTextureAlphaMod(SDL_Texture *texture, Uint8 alpha);
int SDL_GetTextureAlphaMod(SDL_Texture *texture, Uint8 *alpha);
int SDL_SetTextureBlendMode(SDL_Texture *texture, SDL_BlendMode blendMode);
int SDL_GetTextureBlendMode(SDL_Texture *texture, SDL_BlendMode *blendMode);
SDL_Texture *SDL_CreateTextureFromSurface(SDL_Renderer *renderer, SDL_Surface *surface);
int SDL_RenderReadPixels(SDL_Renderer *renderer, const SDL_Rect *rect, Uint32 format, void *pixels, int pitch);
SDL_Renderer *SDL_GetRenderer(SDL_Window *window);
SDL_Keymod SDL_GetModState(void);
Uint64 SDL_GetTicks64(void);
char *SDL_GetPrefPath(const char *org, const char *app);
int SDL_GetCurrentDisplayMode(int displayIndex, SDL_DisplayMode *mode);
void SDL_RestoreWindow(SDL_Window *window);
SDL_bool SDL_PixelFormatEnumToMasks(Uint32 format, int *bpp, Uint32 *Rmask, Uint32 *Gmask, Uint32 *Bmask, Uint32 *Amask);
SDL_Surface *SDL_CreateRGBSurfaceWithFormat(Uint32 flags, int width, int height, int depth, Uint32 format);
SDL_Surface *SDL_GetWindowSurface(SDL_Window *window);
int SDL_UpdateWindowSurface(SDL_Window *window);
#include <SDL_system.h>
#include <SDL_main.h>
#endif
`;

/*
 * SDL_system.h: on Android, the JNIEnv and the activity, which an application's own native code reaches Java through.
 * SDL_main.h: on Android the program's main is SDL_main, which SDL's Java calls (SDL_MAIN_HANDLED keeps the name).
 * Both as SDL 2.30.12's headers have them.
 */
const SDL_SYSTEM = `
#ifndef _PRISM_SDL_SYSTEM_H
#define _PRISM_SDL_SYSTEM_H
#ifdef __ANDROID__
void *SDL_AndroidGetJNIEnv(void);
void *SDL_AndroidGetActivity(void);
#endif
#endif
`;
const SDL_MAIN_H = `
#ifndef _PRISM_SDL_MAIN_H
#define _PRISM_SDL_MAIN_H
#if defined(__ANDROID__) && !defined(SDL_MAIN_HANDLED)
#define SDL_MAIN_NEEDED
#endif
#if defined(SDL_MAIN_NEEDED) && !defined(SDL_MAIN_HANDLED)
#define main SDL_main
#endif
int SDL_main(int argc, char *argv[]);
#endif
`;

/*
 * SDL_image, which is its own library as SDL_mixer is. What it does with a file is in
 * src/env/sdl2-image.js; IMG_GetError is SDL's own error string, as in the real header.
 */
const SDL_IMAGE = `
#ifndef _PRISM_SDL_IMAGE_H
#define _PRISM_SDL_IMAGE_H
#include <SDL.h>
SDL_Surface *IMG_Load(const char *file);
SDL_Surface *IMG_Load_RW(SDL_RWops *src, int freesrc);
int IMG_SavePNG(SDL_Surface *surface, const char *file);
#define IMG_GetError SDL_GetError
/* IMG_Init answers the formats it was asked for that it has: the decoders src/env/sdl2-image.js has, PNG. */
#define IMG_INIT_JPG  0x00000001
#define IMG_INIT_PNG  0x00000002
#define IMG_INIT_TIF  0x00000004
#define IMG_INIT_WEBP 0x00000008
#define IMG_INIT_JXL  0x00000010
#define IMG_INIT_AVIF 0x00000020
int IMG_Init(int flags);
void IMG_Quit(void);
#endif
`;

export const SDL2_HEADERS = {
  'SDL_image.h': SDL_IMAGE,
  'SDL2/SDL_image.h': SDL_IMAGE,
  'SDL.h': SDL_MAIN,
  'SDL_system.h': SDL_SYSTEM,
  'SDL_main.h': SDL_MAIN_H,
  // A library built against SDL 2 (SDL2_ttf) brackets its declarations with these; on Linux they are empty.
  'SDL_rwops.h': '#include <SDL.h>\n',
  'SDL_version.h': '#include <SDL.h>\n',
  'SDL_misc.h': '#include <SDL.h>\n',
  'SDL_keyboard.h': '#include <SDL.h>\n',
  'SDL_gamecontroller.h': '#include <SDL.h>\n',
  'SDL_haptic.h': '#include <SDL.h>\n',
  /* SDL 2.0.14's: the host names no preferred locale, so SDL_GetPreferredLocales answers NULL, as SDL does then. */
  'SDL_locale.h': '#include <SDL.h>\n#ifndef _PRISM_SDL_LOCALE_H\n#define _PRISM_SDL_LOCALE_H\ntypedef struct SDL_Locale { const char *language; const char *country; } SDL_Locale;\nSDL_Locale *SDL_GetPreferredLocales(void);\n#endif\n',
  'SDL_thread.h': '#include <SDL.h>\n',
  'begin_code.h': '#ifndef DECLSPEC\n#define DECLSPEC\n#endif\n#ifndef SDLCALL\n#define SDLCALL\n#endif\n',
  'close_code.h': '',
  'SDL2/SDL.h': SDL_MAIN,
  'SDL_stdinc.h': SDL_STDINC,
  // SDL 1.2's name for the same file, which SDL2 keeps as a compatibility alias and OpenTyrian
  // still writes.
  'SDL_types.h': SDL_STDINC,
  'SDL_endian.h': SDL_ENDIAN,
  'SDL_scancode.h': SDL_SCANCODE,
  'SDL_keycode.h': SDL_KEYCODE,
  'SDL_pixels.h': SDL_PIXELS,
  'SDL_rect.h': SDL_RECT,
  'SDL_surface.h': SDL_SURFACE,
  'SDL_events.h': SDL_EVENTS,
  'SDL_video.h': SDL_VIDEO,
  'SDL_audio.h': SDL_AUDIO,
  'SDL_joystick.h': SDL_JOYSTICK,
  'SDL_log.h': SDL_LOG,
  // What these declare is in SDL_video.h here; the names are SDL's, for the programs that include them.
  // SDL 2's SDL_opengl.h brings gl.h and glext.h -- not glu.h, which SDL 1.2's did.
  'SDL_opengl.h': '#include <GL/gl.h>\n#ifndef NO_SDL_GLEXT\n#include <GL/glext.h>\n#endif\n',
  'SDL2/SDL_opengl.h': '#include <GL/gl.h>\n#ifndef NO_SDL_GLEXT\n#include <GL/glext.h>\n#endif\n',
  'SDL_mouse.h': '#include <SDL.h>\n',
  'SDL_clipboard.h': '#include <SDL.h>\n',
  /*
   * The window-manager info (SDL_syswm.h) and Vulkan surfaces (SDL_vulkan.h): the page is neither a
   * window manager nor a Vulkan device. The functions exist so a program that names them links;
   * each answers as SDL does when the subsystem is absent (SDL_FALSE, an error) -- src/env/sdl2.js.
   */
  'SDL_syswm.h': '#include <SDL.h>\n#ifndef _PRISM_SDL_SYSWM_H\n#define _PRISM_SDL_SYSWM_H\ntypedef enum { SDL_SYSWM_UNKNOWN } SDL_SYSWM_TYPE;\ntypedef struct SDL_SysWMinfo { SDL_version version; SDL_SYSWM_TYPE subsystem; union { Uint8 dummy[64]; } info; } SDL_SysWMinfo;\nSDL_bool SDL_GetWindowWMInfo(SDL_Window *window, SDL_SysWMinfo *info);\n#endif\n',
  'SDL_vulkan.h': '#include <SDL.h>\n#ifndef _PRISM_SDL_VULKAN_H\n#define _PRISM_SDL_VULKAN_H\nvoid SDL_Vulkan_GetDrawableSize(SDL_Window *window, int *w, int *h);\n#endif\n',
};
