// pango.js — the part of Pango (over glib, FreeType and fontconfig) that lays out a plain or marked-up text, as C.
//
// For a program that carries SDL_Pango (tools/gate-sdl-pango.mjs, Frozen Bubble): SDL_Pango's source compiles
// unmodified over these headers and this unit, which itself calls the program's own FreeType. The structures the
// headers declare are the library's (Pango 1.50, i386): the gate builds the same source over the same headers with
// gcc and links Debian's libpangoft2, whose layouts it compares.
//
// What is here: paragraphs, word wrapping, alignment, kerning, the f-ligatures, sizes, bold and oblique, underline,
// strike-through and colours, <b> <i> <u> <s> <tt> <big> <small> and <span> in markup. What is not: right-to-left
// and complex scripts, a fallback from one font to another, tabs set by the program.
//
// Fonts. Fontconfig is not here either: a family is DejaVu Sans, Sans Mono or Serif, which is what Debian's answers
// for "sans", "monospace" and "serif". The files are looked for as XDG says, in fonts/ and fonts/truetype/dejavu/
// under $XDG_DATA_HOME, then $XDG_DATA_DIRS (by default /usr/local/share and /usr/share).
export const PANGO_USED = /\bpango_layout_/;

const PANGO_H = `
#ifndef __PANGO_H__
#define __PANGO_H__
#include <stdlib.h>
#include <string.h>

/* glib, as far as Pango's interface and its users name it */
typedef int gint; typedef int gboolean; typedef unsigned int guint; typedef unsigned char guchar; typedef char gchar;
typedef unsigned char guint8; typedef unsigned short guint16; typedef unsigned int guint32; typedef void *gpointer;
typedef const void *gconstpointer;
typedef struct _GSList { gpointer data; struct _GSList *next; } GSList;
#ifndef TRUE
#define TRUE 1
#define FALSE 0
#endif
#ifndef MIN
#define MIN(a, b) (((a) < (b)) ? (a) : (b))
#define MAX(a, b) (((a) > (b)) ? (a) : (b))
#endif
#define G_CONST_RETURN const
gpointer g_malloc(size_t n);
void g_free(gpointer p);
void g_type_init(void);
gpointer g_object_ref(gpointer object);
void g_object_unref(gpointer object);
gboolean g_get_charset(const char **charset);

#define PANGO_SCALE 1024
#define PANGO_PIXELS(d) (((int)(d) + 512) >> 10)
#define PANGO_PIXELS_FLOOR(d) (((int)(d)) >> 10)
#define PANGO_PIXELS_CEIL(d) (((int)(d) + 1023) >> 10)

typedef struct _PangoContext PangoContext;
typedef struct _PangoFontMap PangoFontMap;
typedef struct _PangoFont PangoFont;
typedef struct _PangoFontDescription PangoFontDescription;
typedef struct _PangoLayout PangoLayout;
typedef struct _PangoLayoutIter PangoLayoutIter;
typedef struct _PangoLanguage PangoLanguage;
typedef struct _PangoAttrList PangoAttrList;
typedef guint32 PangoGlyph;

typedef struct { int x, y, width, height; } PangoRectangle;
typedef struct { guint16 red, green, blue; } PangoColor;

typedef enum { PANGO_ALIGN_LEFT, PANGO_ALIGN_CENTER, PANGO_ALIGN_RIGHT } PangoAlignment;
typedef enum { PANGO_UNDERLINE_NONE, PANGO_UNDERLINE_SINGLE, PANGO_UNDERLINE_DOUBLE, PANGO_UNDERLINE_LOW, PANGO_UNDERLINE_ERROR } PangoUnderline;
typedef enum { PANGO_DIRECTION_LTR, PANGO_DIRECTION_RTL, PANGO_DIRECTION_TTB_LTR, PANGO_DIRECTION_TTB_RTL,
  PANGO_DIRECTION_WEAK_LTR, PANGO_DIRECTION_WEAK_RTL, PANGO_DIRECTION_NEUTRAL } PangoDirection;
typedef enum { PANGO_ATTR_INVALID, PANGO_ATTR_LANGUAGE, PANGO_ATTR_FAMILY, PANGO_ATTR_STYLE, PANGO_ATTR_WEIGHT, PANGO_ATTR_VARIANT,
  PANGO_ATTR_STRETCH, PANGO_ATTR_SIZE, PANGO_ATTR_FONT_DESC, PANGO_ATTR_FOREGROUND, PANGO_ATTR_BACKGROUND, PANGO_ATTR_UNDERLINE,
  PANGO_ATTR_STRIKETHROUGH, PANGO_ATTR_RISE, PANGO_ATTR_SHAPE, PANGO_ATTR_SCALE } PangoAttrType;

typedef struct { PangoAttrType type; void *copy, *destroy, *equal; } PangoAttrClass;
typedef struct { const PangoAttrClass *klass; guint start_index, end_index; } PangoAttribute;
typedef struct { PangoAttribute attr; int value; } PangoAttrInt;
typedef struct { PangoAttribute attr; PangoColor color; } PangoAttrColor;
typedef struct { PangoAttribute attr; PangoRectangle ink_rect, logical_rect; void *data, *copy_func, *destroy_func; } PangoAttrShape;

typedef struct {
  void *shape_engine, *lang_engine; PangoFont *font;
  guint8 level, gravity, flags, script;
  PangoLanguage *language; GSList *extra_attrs;
} PangoAnalysis;
typedef struct { int offset, length, num_chars; PangoAnalysis analysis; int char_offset; } PangoItem;
typedef struct { int width, x_offset, y_offset; } PangoGlyphGeometry;
typedef struct { PangoGlyph glyph; PangoGlyphGeometry geometry; guint attr; } PangoGlyphInfo;
typedef struct { int num_glyphs; PangoGlyphInfo *glyphs; int *log_clusters; int space; } PangoGlyphString;
typedef struct { PangoItem *item; PangoGlyphString *glyphs; int y_offset, start_x_offset, end_x_offset; } PangoGlyphItem;
typedef PangoGlyphItem PangoLayoutRun;
typedef struct { PangoLayout *layout; int start_index, length; GSList *runs; guint is_paragraph_start : 1, resolved_dir : 3; } PangoLayoutLine;

PangoLanguage *pango_language_from_string(const char *language);
PangoFontDescription *pango_font_description_from_string(const char *str);
PangoFontDescription *pango_font_description_new(void);
void pango_font_description_merge(PangoFontDescription *desc, const PangoFontDescription *from, gboolean replace);
void pango_font_description_unset_fields(PangoFontDescription *desc, int fields);
void pango_font_description_free(PangoFontDescription *desc);
void pango_context_set_language(PangoContext *context, PangoLanguage *language);
void pango_context_set_base_dir(PangoContext *context, PangoDirection direction);
PangoLayout *pango_layout_new(PangoContext *context);
void pango_layout_set_attributes(PangoLayout *layout, PangoAttrList *attrs);
void pango_layout_set_text(PangoLayout *layout, const char *text, int length);
void pango_layout_set_markup(PangoLayout *layout, const char *markup, int length);
void pango_layout_set_auto_dir(PangoLayout *layout, gboolean auto_dir);
void pango_layout_set_alignment(PangoLayout *layout, PangoAlignment alignment);
void pango_layout_set_font_description(PangoLayout *layout, const PangoFontDescription *desc);
void pango_layout_set_width(PangoLayout *layout, int width);
int pango_layout_get_line_count(PangoLayout *layout);
void pango_layout_get_extents(PangoLayout *layout, PangoRectangle *ink_rect, PangoRectangle *logical_rect);
PangoLayoutIter *pango_layout_get_iter(PangoLayout *layout);
gboolean pango_layout_iter_next_line(PangoLayoutIter *iter);
PangoLayoutLine *pango_layout_iter_get_line(PangoLayoutIter *iter);
void pango_layout_iter_get_line_extents(PangoLayoutIter *iter, PangoRectangle *ink_rect, PangoRectangle *logical_rect);
int pango_layout_iter_get_baseline(PangoLayoutIter *iter);
void pango_layout_iter_free(PangoLayoutIter *iter);
void pango_glyph_string_extents(PangoGlyphString *glyphs, PangoFont *font, PangoRectangle *ink_rect, PangoRectangle *logical_rect);
#endif
`;

const PANGOFT2_H = `
#ifndef __PANGOFT2_H__
#define __PANGOFT2_H__
#include <ft2build.h>
#include FT_FREETYPE_H
#include <pango/pango.h>
typedef struct _PangoFT2FontMap PangoFT2FontMap;
#define PANGO_FT2_FONT_MAP(object) ((PangoFT2FontMap *)(object))
PangoFontMap *pango_ft2_font_map_new(void);
void pango_ft2_font_map_set_resolution(PangoFT2FontMap *fontmap, double dpi_x, double dpi_y);
PangoContext *pango_ft2_font_map_create_context(PangoFT2FontMap *fontmap);
void pango_ft2_render(FT_Bitmap *bitmap, PangoFont *font, PangoGlyphString *glyphs, int x, int y);
#endif
`;

export const PANGO_HEADERS = { 'pango/pango.h': PANGO_H, 'pango/pangoft2.h': PANGOFT2_H };

export const PANGO_C = `
#include <stdio.h>
#include <pango/pango.h>
#include <pango/pangoft2.h>
#include FT_GLYPH_H
#include FT_OUTLINE_H

/* objects: what g_object_ref and g_object_unref count */
typedef struct { int refs; void (*destroy)(void *); } PrismObject;

struct _PangoFontDescription { char *family; int size, bold, oblique; int has_size, has_weight, has_style; };
struct _PangoFontMap { PrismObject o; double dpi; };
struct _PangoContext { PrismObject o; PangoFontMap *map; PangoFontDescription desc; };
/* a face at a size; they stay for the program's life, as faces do in a font map's cache */
struct _PangoFont { PangoFont *next; FT_Face face; int family, bold, oblique; double pixels; int ascent, descent; };
/* a stretch of text drawn one way */
typedef struct { int end, bold, oblique, mono, size, underline, strike, rise, fg_set, bg_set; double scale; PangoColor fg, bg; } Style;
typedef struct { PangoLayoutLine line; int x, y, width, height, baseline; } Line;
struct _PangoLayout {
  PrismObject o; PangoContext *context; PangoFontDescription *desc; char *text; int length, width, dirty;
  PangoAlignment alignment; Style *styles; int nstyles; Line *lines; int nlines, total_width, total_height, x;
};
struct _PangoLayoutIter { PangoLayout *layout; int at; };

gpointer g_malloc(size_t n) { void *p; if (!n) return NULL; p = calloc(1, n); if (!p) abort(); return p; }
void g_free(gpointer p) { free(p); }
void g_type_init(void) {}
gpointer g_object_ref(gpointer p) { ((PrismObject *)p)->refs++; return p; }
void g_object_unref(gpointer p) { PrismObject *o = p; if (--o->refs == 0) { o->destroy(p); g_free(p); } }
gboolean g_get_charset(const char **charset) { if (charset) *charset = "UTF-8"; return TRUE; }
PangoLanguage *pango_language_from_string(const char *language) { return (PangoLanguage *)language; }

static char *copy(const char *s, int n) { char *r = g_malloc(n + 1); memcpy(r, s, n); r[n] = 0; return r; }

/* --- font descriptions: "family words style-words size" ------------------------------------------ */
static int word_is(const char *w, int n, const char *name) {
  int i;
  for (i = 0; i < n; i++) { int c = w[i]; if (c >= 'A' && c <= 'Z') c += 32; if (c != name[i] || !name[i]) return 0; }
  return !name[n];
}
static int style_word(PangoFontDescription *d, const char *w, int n) {
  static const struct { const char *name; int bold, oblique; } words[] = {
    { "normal", 0, 0 }, { "regular", 0, 0 }, { "roman", -1, 0 }, { "book", 0, -1 }, { "light", 0, -1 }, { "medium", 0, -1 },
    { "semi-bold", 1, -1 }, { "bold", 1, -1 }, { "heavy", 1, -1 }, { "black", 1, -1 }, { "italic", -1, 1 }, { "oblique", -1, 1 } };
  unsigned i;
  for (i = 0; i < sizeof words / sizeof *words; i++) if (word_is(w, n, words[i].name)) {
    if (words[i].bold >= 0 && !d->has_weight) { d->bold = words[i].bold; d->has_weight = 1; }
    if (words[i].oblique >= 0 && !d->has_style) { d->oblique = words[i].oblique; d->has_style = 1; }
    return 1;
  }
  return 0;
}
PangoFontDescription *pango_font_description_new(void) { return g_malloc(sizeof(PangoFontDescription)); }
PangoFontDescription *pango_font_description_from_string(const char *str) {
  PangoFontDescription *d = pango_font_description_new();
  int end = strlen(str), at, first = 1;
  for (;;) {
    while (end && str[end - 1] == ' ') end--;
    for (at = end; at && str[at - 1] != ' ' && str[at - 1] != ','; at--) ;
    if (at == end) break;
    if (first) {                    /* a size is the last word or nowhere: "sans 11 bold" names a family "sans 11" */
      char *stop; double v = strtod(str + at, &stop); int px = stop == str + end - 2 && !strncmp(stop, "px", 2);
      first = 0;
      if (stop != str + at && (stop == str + end || px) && v >= 0) { d->size = (int)(v * PANGO_SCALE + 0.5); d->has_size = px ? 2 : 1; end = at; continue; }
    }
    if (!style_word(d, str + at, end - at)) break;
    end = at;
  }
  while (end && (str[end - 1] == ' ' || str[end - 1] == ',')) end--;
  if (end) d->family = copy(str, end);
  return d;
}
void pango_font_description_merge(PangoFontDescription *d, const PangoFontDescription *from, gboolean replace) {
  if (!from) return;
  if (from->family && (replace || !d->family)) { g_free(d->family); d->family = copy(from->family, strlen(from->family)); }
  if (from->has_size && (replace || !d->has_size)) { d->size = from->size; d->has_size = from->has_size; }
  if (from->has_weight && (replace || !d->has_weight)) { d->bold = from->bold; d->has_weight = 1; }
  if (from->has_style && (replace || !d->has_style)) { d->oblique = from->oblique; d->has_style = 1; }
}
/* 1 family, 2 style, 8 weight, 32 size */
void pango_font_description_unset_fields(PangoFontDescription *d, int fields) {
  if (fields & 1) { g_free(d->family); d->family = NULL; }
  if (fields & 2) d->has_style = d->oblique = 0;
  if (fields & 8) d->has_weight = d->bold = 0;
  if (fields & 32) d->has_size = d->size = 0;
}
void pango_font_description_free(PangoFontDescription *d) { if (d) { g_free(d->family); g_free(d); } }

/* --- fonts ---------------------------------------------------------------------------------------- */
static FT_Library library;
static PangoFont *fonts;

static FT_Face open_in(const char *dirs, int n, const char *name) {
  static const char *const under[] = { "fonts", "fonts/truetype/dejavu" };
  char path[1024]; FT_Face face; unsigned i;
  for (i = 0; i < 2; i++) {
    if (n + strlen(under[i]) + strlen(name) + 3 > sizeof path) continue;
    sprintf(path, "%.*s/%s/%s", n, dirs, under[i], name);
    if (!FT_New_Face(library, path, 0, &face)) return face;
  }
  return NULL;
}
static FT_Face open_face(int family, int bold) {
  static const char *const names[] = { "DejaVuSans", "DejaVuSansMono", "DejaVuSerif" };
  const char *home = getenv("XDG_DATA_HOME"), *dirs = getenv("XDG_DATA_DIRS"), *p; char name[64]; FT_Face face;
  if (!library && FT_Init_FreeType(&library)) return NULL;
  sprintf(name, "%s%s.ttf", names[family], bold ? "-Bold" : "");
  if (home && *home && (face = open_in(home, strlen(home), name))) return face;
  if (!dirs || !*dirs) dirs = "/usr/local/share:/usr/share";
  for (p = dirs; *p; ) {
    const char *end = strchr(p, ':'); int n = end ? end - p : (int)strlen(p);
    if (n && (face = open_in(p, n, name))) return face;
    p += n; if (*p) p++;
  }
  return NULL;
}
static PangoFont *font_for(int family, int bold, int oblique, double pixels) {
  PangoFont *f; FT_Face face = NULL;
  for (f = fonts; f; f = f->next) if (f->family == family && f->bold == bold) {
    if (f->oblique == oblique && f->pixels == pixels) return f;
    face = f->face;
  }
  if (!face) face = open_face(family, bold);
  if (!face && (family || bold)) return font_for(0, 0, oblique, pixels);
  if (!face) { fprintf(stderr, "Pango: DejaVuSans.ttf not found under XDG_DATA_DIRS (/usr/share/fonts/truetype/dejavu)\\n"); exit(1); }
  f = g_malloc(sizeof *f);
  f->face = face; f->family = family; f->bold = bold; f->oblique = oblique; f->pixels = pixels;
  f->ascent = (int)(face->ascender * pixels * PANGO_SCALE / face->units_per_EM + 0.5);
  f->descent = (int)(-face->descender * pixels * PANGO_SCALE / face->units_per_EM + 0.5);
  f->next = fonts;
  return fonts = f;
}
static FT_GlyphSlot load_glyph(PangoFont *f, PangoGlyph g) {
  static const FT_Matrix slant = { 0x10000, 0x3333, 0, 0x10000 };     /* fontconfig's synthetic oblique: 0.2 */
  FT_Set_Char_Size(f->face, (FT_F26Dot6)(f->pixels * 64 + 0.5), 0, 0, 0);
  FT_Set_Transform(f->face, f->oblique ? (FT_Matrix *)&slant : NULL, NULL);
  if (FT_Load_Glyph(f->face, g, FT_LOAD_NO_BITMAP | FT_LOAD_TARGET_LIGHT) || FT_Render_Glyph(f->face->glyph, FT_RENDER_MODE_NORMAL)) return NULL;
  return f->face->glyph;
}
static int scaled(PangoFont *f, long units) { double v = units * f->pixels * PANGO_SCALE / f->face->units_per_EM; return (int)(v < 0 ? v - 0.5 : v + 0.5); }

void pango_ft2_render(FT_Bitmap *bitmap, PangoFont *font, PangoGlyphString *glyphs, int x, int y) {
  int i, pen = 0;
  for (i = 0; i < glyphs->num_glyphs; i++) {
    PangoGlyphInfo *gi = glyphs->glyphs + i;
    FT_GlyphSlot s = gi->glyph ? load_glyph(font, gi->glyph) : NULL;
    if (s) {
      int left = x + PANGO_PIXELS(pen + gi->geometry.x_offset) + s->bitmap_left, top = y + PANGO_PIXELS(gi->geometry.y_offset) - s->bitmap_top, r, c;
      for (r = 0; r < (int)s->bitmap.rows; r++) for (c = 0; c < (int)s->bitmap.width; c++) {
        int dx = left + c, dy = top + r, v;
        if (dx < 0 || dy < 0 || dx >= (int)bitmap->width || dy >= (int)bitmap->rows) continue;
        v = bitmap->buffer[dy * bitmap->pitch + dx] + s->bitmap.buffer[r * s->bitmap.pitch + c];
        bitmap->buffer[dy * bitmap->pitch + dx] = v > 255 ? 255 : v;
      }
    }
    pen += gi->geometry.width;
  }
}
void pango_glyph_string_extents(PangoGlyphString *glyphs, PangoFont *font, PangoRectangle *ink, PangoRectangle *logical) {
  int i, pen = 0, x0 = 0, x1 = 0, y0 = 0, y1 = 0, any = 0;
  for (i = 0; i < glyphs->num_glyphs; i++) {
    PangoGlyphInfo *gi = glyphs->glyphs + i;
    FT_GlyphSlot s = ink && gi->glyph ? load_glyph(font, gi->glyph) : NULL;
    if (s && s->bitmap.width && s->bitmap.rows) {
      int l = pen + s->bitmap_left * PANGO_SCALE, t = -s->bitmap_top * PANGO_SCALE, r = l + s->bitmap.width * PANGO_SCALE, b = t + s->bitmap.rows * PANGO_SCALE;
      if (!any || l < x0) x0 = l; if (!any || t < y0) y0 = t; if (!any || r > x1) x1 = r; if (!any || b > y1) y1 = b;
      any = 1;
    }
    pen += gi->geometry.width;
  }
  if (ink) { ink->x = x0; ink->y = y0; ink->width = x1 - x0; ink->height = y1 - y0; }
  if (logical) { logical->x = 0; logical->y = -font->ascent; logical->width = pen; logical->height = font->ascent + font->descent; }
}

/* --- font map and context -------------------------------------------------------------------------- */
static void nothing(void *p) { (void)p; }
PangoFontMap *pango_ft2_font_map_new(void) { PangoFontMap *m = g_malloc(sizeof *m); m->o.refs = 1; m->o.destroy = nothing; m->dpi = 72; return m; }
void pango_ft2_font_map_set_resolution(PangoFT2FontMap *m, double x, double y) { (void)x; ((PangoFontMap *)m)->dpi = y; }
static void context_destroy(void *p) { PangoContext *c = p; g_object_unref(c->map); g_free(c->desc.family); }
PangoContext *pango_ft2_font_map_create_context(PangoFT2FontMap *m) {
  PangoContext *c = g_malloc(sizeof *c);
  c->o.refs = 1; c->o.destroy = context_destroy; c->map = g_object_ref(m);
  c->desc.family = copy("serif", 5); c->desc.size = 12 * PANGO_SCALE; c->desc.has_size = 1;
  return c;
}
void pango_context_set_language(PangoContext *c, PangoLanguage *l) { (void)c; (void)l; }
void pango_context_set_base_dir(PangoContext *c, PangoDirection d) { (void)c; (void)d; }

/* --- layouts ---------------------------------------------------------------------------------------- */
static void drop_lines(PangoLayout *l) {
  int i; GSList *r, *a;
  for (i = 0; i < l->nlines; i++) for (r = l->lines[i].line.runs; r; ) {
    PangoLayoutRun *run = r->data; GSList *next = r->next;
    for (a = run->item->analysis.extra_attrs; a; ) { GSList *n = a->next; g_free(a->data); g_free(a); a = n; }
    g_free(run->glyphs->glyphs); g_free(run->glyphs->log_clusters); g_free(run->glyphs); g_free(run->item); g_free(run); g_free(r);
    r = next;
  }
  g_free(l->lines); l->lines = NULL; l->nlines = 0; l->dirty = 1;
}
static void layout_destroy(void *p) {
  PangoLayout *l = p;
  drop_lines(l); g_free(l->text); g_free(l->styles); pango_font_description_free(l->desc); g_object_unref(l->context);
}
PangoLayout *pango_layout_new(PangoContext *c) {
  PangoLayout *l = g_malloc(sizeof *l);
  l->o.refs = 1; l->o.destroy = layout_destroy; l->context = g_object_ref(c); l->text = copy("", 0); l->width = -1; l->dirty = 1;
  return l;
}
void pango_layout_set_attributes(PangoLayout *l, PangoAttrList *attrs) { (void)attrs; drop_lines(l); g_free(l->styles); l->styles = NULL; l->nstyles = 0; }
void pango_layout_set_text(PangoLayout *l, const char *text, int length) {
  int n = strlen(text);
  if (length < 0 || length > n) length = n;
  drop_lines(l); g_free(l->text); l->text = copy(text, length); l->length = length;
}
void pango_layout_set_auto_dir(PangoLayout *l, gboolean d) { (void)l; (void)d; }
void pango_layout_set_alignment(PangoLayout *l, PangoAlignment a) { if (l->alignment != a) { drop_lines(l); l->alignment = a; } }
void pango_layout_set_width(PangoLayout *l, int width) { if (l->width != width) { drop_lines(l); l->width = width; } }
void pango_layout_set_font_description(PangoLayout *l, const PangoFontDescription *d) {
  drop_lines(l); pango_font_description_free(l->desc); l->desc = NULL;
  if (d) { l->desc = pango_font_description_new(); pango_font_description_merge(l->desc, d, TRUE); }
}

/* --- markup ------------------------------------------------------------------------------------------ */
static int hex(int c) { return c >= '0' && c <= '9' ? c - '0' : (c | 32) >= 'a' && (c | 32) <= 'f' ? (c | 32) - 'a' + 10 : -1; }
static int parse_color(const char *s, int n, PangoColor *out) {
  static const struct { const char *name; int rgb; } named[] = { { "black", 0 }, { "white", 0xffffff }, { "red", 0xff0000 }, { "green", 0x00ff00 },
    { "blue", 0x0000ff }, { "yellow", 0xffff00 }, { "cyan", 0x00ffff }, { "magenta", 0xff00ff }, { "gray", 0xbebebe }, { "grey", 0xbebebe }, { "orange", 0xffa500 } };
  int v[3] = { 0, 0, 0 }, i, k; unsigned j;
  if (n && *s == '#' && (n - 1) % 3 == 0 && n > 1) {
    int digits = (n - 1) / 3;
    for (i = 0; i < 3; i++) for (k = 0; k < 4; k++) { int h = hex(s[1 + i * digits + k % digits]); if (h < 0) return 0; v[i] = v[i] * 16 + h; }
  } else {
    for (j = 0; j < sizeof named / sizeof *named && !word_is(s, n, named[j].name); j++) ;
    if (j == sizeof named / sizeof *named) return 0;
    for (i = 0; i < 3; i++) v[i] = (named[j].rgb >> (16 - 8 * i) & 255) * 257;
  }
  out->red = v[0]; out->green = v[1]; out->blue = v[2];
  return 1;
}
static void span_attribute(Style *s, const char *k, int kn, const char *v, int vn) {
#define KEY(name) word_is(k, kn, name)
  if (KEY("foreground") || KEY("fgcolor") || KEY("color")) s->fg_set = parse_color(v, vn, &s->fg);
  else if (KEY("background") || KEY("bgcolor")) s->bg_set = parse_color(v, vn, &s->bg);
  else if (KEY("weight") || KEY("font_weight")) s->bold = word_is(v, vn, "bold") || word_is(v, vn, "heavy") || word_is(v, vn, "ultrabold") || atoi(v) >= 600;
  else if (KEY("style") || KEY("font_style")) s->oblique = !word_is(v, vn, "normal");
  else if (KEY("underline")) s->underline = word_is(v, vn, "single") ? PANGO_UNDERLINE_SINGLE : word_is(v, vn, "double") ? PANGO_UNDERLINE_DOUBLE
    : word_is(v, vn, "low") ? PANGO_UNDERLINE_LOW : word_is(v, vn, "error") ? PANGO_UNDERLINE_ERROR : PANGO_UNDERLINE_NONE;
  else if (KEY("strikethrough")) s->strike = word_is(v, vn, "true");
  else if (KEY("rise")) s->rise = atoi(v);
  else if (KEY("size") || KEY("font_size")) {
    static const char *const names[] = { "xx-small", "x-small", "small", "medium", "large", "x-large", "xx-large" };
    static const double scales[] = { 0.5787037037037, 0.6944444444444, 0.8333333333333, 1.0, 1.2, 1.44, 1.728 };
    int i;
    if (*v >= '0' && *v <= '9') { s->size = atoi(v); s->scale = 1; }
    else for (i = 0; i < 7; i++) if (word_is(v, vn, names[i])) s->scale = scales[i];
  }
#undef KEY
}
void pango_layout_set_markup(PangoLayout *l, const char *markup, int length) {
  Style stack[32], *styles; int depth = 0, n = 0, out = 0, i = 0, size = strlen(markup); char *text;
  if (length < 0 || length > size) length = size;
  text = g_malloc(length + 1); styles = g_malloc((length + 2) * sizeof *styles);
  memset(stack, 0, sizeof stack); stack[0].scale = 1; stack[0].bold = stack[0].oblique = -1;
  while (i < length) {
    if (markup[i] == '<') {
      int close = i + 1 < length && markup[i + 1] == '/', at = i + 1 + close, end, name; const char *t = markup + at;
      for (end = at; end < length && markup[end] != '>'; end++) ;
      for (name = 0; at + name < end && t[name] != ' ' && t[name] != '/'; name++) ;
      stack[depth].end = out;
      if (!n || styles[n - 1].end != out) styles[n++] = stack[depth];
      if (close) { if (depth) depth--; }
      else if (depth < 31) {
        Style *s = stack + depth + 1; *s = stack[depth]; depth++;
        if (word_is(t, name, "b")) s->bold = 1; else if (word_is(t, name, "i")) s->oblique = 1;
        else if (word_is(t, name, "u")) s->underline = PANGO_UNDERLINE_SINGLE; else if (word_is(t, name, "s")) s->strike = 1;
        else if (word_is(t, name, "tt")) s->mono = 1; else if (word_is(t, name, "big")) s->scale *= 1.2; else if (word_is(t, name, "small")) s->scale /= 1.2;
        else if (word_is(t, name, "span")) {
          int a = at + name;
          while (a < end) {
            int k = a, kn, v; char quote;
            while (k < end && markup[k] == ' ') k++;
            for (kn = 0; k + kn < end && markup[k + kn] != '='; kn++) ;
            v = k + kn + 1; if (v >= end) break;
            quote = markup[v++];
            for (a = v; a < end && markup[a] != quote; a++) ;
            span_attribute(s, markup + k, kn, markup + v, a - v);
            a++;
          }
        }
        if (end > at && markup[end - 1] == '/') depth--;
      }
      i = end + 1;
    } else if (markup[i] == '&') {
      static const struct { const char *name; char c; } entities[] = { { "&amp;", '&' }, { "&lt;", '<' }, { "&gt;", '>' }, { "&quot;", '"' }, { "&apos;", '\\'' } };
      unsigned e;
      for (e = 0; e < 5 && strncmp(markup + i, entities[e].name, strlen(entities[e].name)); e++) ;
      if (e < 5) { text[out++] = entities[e].c; i += strlen(entities[e].name); } else text[out++] = markup[i++];
    } else text[out++] = markup[i++];
  }
  stack[depth].end = out + 1; styles[n++] = stack[depth];
  drop_lines(l); g_free(l->text); g_free(l->styles);
  l->text = text; l->length = out; l->styles = styles; l->nstyles = n;
}

/* --- laying out ---------------------------------------------------------------------------------------- */
/* alone: the width without the kerning towards the next glyph, which is on another line */
typedef struct { PangoGlyph glyph; int width, alone, at, run; unsigned ch; } Shaped;

static unsigned next_char(const char *s, int length, int *at) {
  const unsigned char *u = (const unsigned char *)s; unsigned c = u[(*at)++]; int more = c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : c >= 0xc0 ? 1 : 0;
  if (!more) return c < 0x80 ? c : 0xfffd;
  c &= 0x3f >> more;
  while (more-- && *at < length && (u[*at] & 0xc0) == 0x80) c = c << 6 | (u[(*at)++] & 0x3f);
  return c;
}
static void *attribute(PangoAttrType type, int size) {
  static PangoAttrClass classes[16]; PangoAttribute *a = g_malloc(size);
  classes[type].type = type; a->klass = &classes[type];
  return a;
}
static void add_attribute(PangoItem *item, void *a) { GSList *n = g_malloc(sizeof *n); n->data = a; n->next = item->analysis.extra_attrs; item->analysis.extra_attrs = n; }

static PangoFont *style_font(PangoLayout *l, const Style *s) {
  PangoFontDescription d; PangoFont *f; int family = 0; double points; const char *p;
  memset(&d, 0, sizeof d);
  pango_font_description_merge(&d, l->desc, TRUE); pango_font_description_merge(&d, &l->context->desc, FALSE);
  for (p = d.family; *p; p++) { if (!strncasecmp(p, "mono", 4)) family = 1; if (!strncasecmp(p, "serif", 5) && p == d.family) family = 2; }
  points = (double)(s && s->size ? s->size : d.size) * (s ? s->scale : 1) / PANGO_SCALE;
  if (s && s->mono) family = 1;
  f = font_for(family, s && s->bold >= 0 ? s->bold : d.bold, s && s->oblique >= 0 ? s->oblique : d.oblique, d.has_size == 2 ? points : points * l->context->map->dpi / 72);
  g_free(d.family);
  return f;
}

/* the glyphs of [from, to) of one run: ligatures of f, kerning, each advance a whole pixel */
static int shape(PangoLayout *l, PangoFont *f, int run, int from, int to, Shaped *out) {
  static const struct { const char *text; unsigned ch; } ligatures[] = { { "ffi", 0xfb03 }, { "ffl", 0xfb04 }, { "ff", 0xfb00 }, { "fi", 0xfb01 }, { "fl", 0xfb02 } };
  int n = 0, at = from, i;
  while (at < to) {
    Shaped *s = out + n++; unsigned k;
    s->at = at; s->run = run;
    s->ch = 0;
    if (l->text[at] == 'f' && f->family != 1) for (k = 0; k < 5; k++) {
      int len = strlen(ligatures[k].text);
      if (at + len <= to && !strncmp(l->text + at, ligatures[k].text, len) && FT_Get_Char_Index(f->face, ligatures[k].ch)) { s->ch = ligatures[k].ch; at += len; break; }
    }
    if (!s->ch) s->ch = next_char(l->text, to, &at);
    s->glyph = FT_Get_Char_Index(f->face, s->ch == '\\t' ? ' ' : s->ch);
    s->width = FT_Load_Glyph(f->face, s->glyph, FT_LOAD_NO_SCALE) ? 0 : scaled(f, f->face->glyph->metrics.horiAdvance);
    if (s->ch == '\\t') s->width *= 8;
  }
  for (i = 0; i < n; i++) out[i].alone = PANGO_PIXELS(out[i].width) * PANGO_SCALE;
  for (i = 0; i + 1 < n; i++) {
    FT_Vector k;
    if (FT_HAS_KERNING(f->face) && !FT_Get_Kerning(f->face, out[i].glyph, out[i + 1].glyph, FT_KERNING_UNSCALED, &k)) out[i].width += scaled(f, k.x);
  }
  for (i = 0; i < n; i++) out[i].width = PANGO_PIXELS(out[i].width) * PANGO_SCALE;
  return n;
}
static int is_space(unsigned c) { return c == ' ' || c == '\\t' || c == 0x3000 || (c >= 0x2000 && c <= 0x200a && c != 0x2007); }
static int breaks_after(const Shaped *s) {
  unsigned c = s->ch, next = s[1].ch;
  if (is_space(next)) return 0;
  return is_space(c) || (c == '-' && !(next >= '0' && next <= '9')) || (c == '/' && !(next >= '0' && next <= '9')) || (c >= 0x2e80 && c < 0xd7a4 && next >= 0x2e80);
}

static void add_line(PangoLayout *l, Shaped *g, int n, int start, int end, PangoFont **font_of, const Style **style_of, PangoFont *empty, int first) {
  Line *line; GSList **tail; int i = 0, ascent = 0, descent = 0;
  l->lines = realloc(l->lines, (l->nlines + 1) * sizeof *l->lines);
  line = &l->lines[l->nlines++]; memset(line, 0, sizeof *line);
  line->line.layout = l; line->line.start_index = start; line->line.length = end - start; line->line.is_paragraph_start = first;
  tail = &line->line.runs;
  while (i < n) {
    int j = i, k; const Style *s = style_of[g[i].run]; PangoFont *f = font_of[g[i].run];
    PangoLayoutRun *run = g_malloc(sizeof *run); GSList *node = g_malloc(sizeof *node);
    while (j < n && g[j].run == g[i].run) j++;
    run->item = g_malloc(sizeof *run->item); run->glyphs = g_malloc(sizeof *run->glyphs);
    run->item->offset = g[i].at; run->item->length = (j < n ? g[j].at : end) - g[i].at; run->item->num_chars = j - i;
    run->item->analysis.font = f;
    run->glyphs->num_glyphs = j - i; run->glyphs->glyphs = g_malloc((j - i) * sizeof *run->glyphs->glyphs); run->glyphs->log_clusters = g_malloc((j - i) * sizeof(int));
    for (k = i; k < j; k++) { run->glyphs->glyphs[k - i].glyph = is_space(g[k].ch) ? 0 : g[k].glyph; run->glyphs->glyphs[k - i].geometry.width = g[k].width; run->glyphs->log_clusters[k - i] = g[k].at - g[i].at; line->width += g[k].width; }
    if (s) {
      if (s->underline) { PangoAttrInt *a = attribute(PANGO_ATTR_UNDERLINE, sizeof *a); a->value = s->underline; add_attribute(run->item, a); }
      if (s->strike) { PangoAttrInt *a = attribute(PANGO_ATTR_STRIKETHROUGH, sizeof *a); a->value = 1; add_attribute(run->item, a); }
      if (s->rise) { PangoAttrInt *a = attribute(PANGO_ATTR_RISE, sizeof *a); a->value = s->rise; add_attribute(run->item, a); }
      if (s->fg_set) { PangoAttrColor *a = attribute(PANGO_ATTR_FOREGROUND, sizeof *a); a->color = s->fg; add_attribute(run->item, a); }
      if (s->bg_set) { PangoAttrColor *a = attribute(PANGO_ATTR_BACKGROUND, sizeof *a); a->color = s->bg; add_attribute(run->item, a); }
    }
    if (f->ascent > ascent) ascent = f->ascent; if (f->descent > descent) descent = f->descent;
    node->data = run; *tail = node; tail = &node->next;
    i = j;
  }
  if (!n) { ascent = empty->ascent; descent = empty->descent; }
  line->baseline = ascent; line->height = ascent + descent;
}

static void lay_out(PangoLayout *l) {
  Shaped *g; PangoFont **font_of, *base; const Style **style_of; int at = 0, i, y = 0, right = 0, runs = 0, count = l->nstyles + 1;
  if (!l->dirty) return;
  l->dirty = 0;
  g = g_malloc((l->length + 2) * sizeof *g); font_of = g_malloc(count * sizeof *font_of); style_of = g_malloc(count * sizeof *style_of);
  base = style_font(l, NULL);
  if (l->nstyles) for (runs = 0; runs < l->nstyles; runs++) { style_of[runs] = l->styles + runs; font_of[runs] = style_font(l, l->styles + runs); }
  else { style_of[0] = NULL; font_of[0] = base; runs = 1; }
  for (;;) {                                         /* a paragraph */
    int end = at, n = 0, from, r, first = 1;
    while (end < l->length && l->text[end] != '\\n') end++;
    for (r = 0, from = at; r < runs && from < end; r++) {
      int to = l->nstyles && l->styles[r].end < end ? l->styles[r].end : end;
      if (to > from) { n += shape(l, font_of[r], r, from, to, g + n); from = to; }
    }
    for (i = 0; i < n || first; first = 0) {         /* a line */
      int j, width = 0, best = 0, stop = n;
      for (j = i; j < n; j++) {
        if (l->width >= 0 && !is_space(g[j].ch) && width + (j + 1 < n && breaks_after(g + j) ? g[j].alone : g[j].width) > l->width && best) { stop = best; break; }
        width += g[j].width;
        if (j + 1 < n && breaks_after(g + j)) best = j + 1;
      }
      if (stop < n) g[stop - 1].width = is_space(g[stop - 1].ch) ? 0 : g[stop - 1].alone;     /* the space a line is broken at has no width */
      add_line(l, g + i, stop - i, n ? g[i].at : at, stop < n ? g[stop].at : end, font_of, style_of, base, first);
      i = stop;
    }
    if (end >= l->length) break;
    at = end + 1;
  }
  for (i = 0; i < l->nlines; i++) if (l->lines[i].width > right) right = l->lines[i].width;
  l->x = 0;
  for (i = 0; i < l->nlines; i++) {
    Line *line = l->lines + i; int room = (l->width >= 0 ? l->width : right) - line->width;
    line->y = y; y += line->height;
    if (l->alignment == PANGO_ALIGN_RIGHT) line->x = room;
    else if (l->alignment == PANGO_ALIGN_CENTER) line->x = PANGO_PIXELS(room / 2) * PANGO_SCALE;
    if (!i || line->x < l->x) l->x = line->x;
  }
  for (right = 0, i = 0; i < l->nlines; i++) { int e = l->lines[i].x + l->lines[i].width - l->x; if (e > right) right = e; }
  l->total_width = right; l->total_height = y;
  g_free(g); g_free(font_of); g_free(style_of);
}

int pango_layout_get_line_count(PangoLayout *l) { lay_out(l); return l->nlines; }
void pango_layout_get_extents(PangoLayout *l, PangoRectangle *ink, PangoRectangle *logical) {
  lay_out(l);
  if (ink) { ink->x = l->x; ink->y = 0; ink->width = l->total_width; ink->height = l->total_height; }
  if (logical) { logical->x = l->x; logical->y = 0; logical->width = l->total_width; logical->height = l->total_height; }
}
PangoLayoutIter *pango_layout_get_iter(PangoLayout *l) { PangoLayoutIter *i = g_malloc(sizeof *i); lay_out(l); i->layout = g_object_ref(l); return i; }
gboolean pango_layout_iter_next_line(PangoLayoutIter *i) { if (i->at + 1 >= i->layout->nlines) return FALSE; i->at++; return TRUE; }
PangoLayoutLine *pango_layout_iter_get_line(PangoLayoutIter *i) { return &i->layout->lines[i->at].line; }
void pango_layout_iter_get_line_extents(PangoLayoutIter *i, PangoRectangle *ink, PangoRectangle *logical) {
  Line *n = i->layout->lines + i->at; PangoRectangle r;
  r.x = n->x; r.y = n->y; r.width = n->width; r.height = n->height;
  if (ink) *ink = r; if (logical) *logical = r;
}
int pango_layout_iter_get_baseline(PangoLayoutIter *i) { Line *n = i->layout->lines + i->at; return n->y + n->baseline; }
void pango_layout_iter_free(PangoLayoutIter *i) { g_object_unref(i->layout); g_free(i); }
`;
