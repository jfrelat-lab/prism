/* What SDL_Pango.h declares beside this file, over SDL_Pango 0.1.2's public functions. */
#include <pango/pango.h>
#include <pango/pangoft2.h>
#include "SDL_Pango.h"

SDLPango_Context *SDLPango_CreateContext_GivenFontDesc(const char *font_desc)
{
    SDLPango_Context *context = SDLPango_CreateContext();
    PangoFontDescription *own = SDLPango_GetPangoFontDescription(context), *given = pango_font_description_from_string(font_desc);
    /* the context keeps its description: emptied, then given the fields that this one sets and no other */
    pango_font_description_unset_fields(own, ~0);
    pango_font_description_merge(own, given, TRUE);
    pango_font_description_free(given);
    return context;
}

void SDLPango_SetText_GivenAlignment(SDLPango_Context *context, const char *text, int length, SDLPango_Alignment alignment)
{
    SDLPango_SetText(context, text, length);
    pango_layout_set_alignment(SDLPango_GetPangoLayout(context), (PangoAlignment)alignment);
}
