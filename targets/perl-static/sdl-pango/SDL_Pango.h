/*
 * SDL_Pango 0.1.2's own header, with the three functions SDL-perl and Frozen Bubble need and the release lacks:
 * every distribution that ships Frozen Bubble adds them to the library, and so do we, beside the untouched source.
 */
#include_next <SDL_Pango.h>
#ifndef PRISM_SDL_PANGO_ADDITIONS
#define PRISM_SDL_PANGO_ADDITIONS
#ifdef __cplusplus
extern "C" {
#endif
typedef enum { SDLPANGO_ALIGN_LEFT, SDLPANGO_ALIGN_CENTER, SDLPANGO_ALIGN_RIGHT } SDLPango_Alignment;
SDLPango_Context *SDLPango_CreateContext_GivenFontDesc(const char *font_desc);
void SDLPango_SetText_GivenAlignment(SDLPango_Context *context, const char *text, int length, SDLPango_Alignment alignment);
#ifdef __cplusplus
}
#endif
#endif
