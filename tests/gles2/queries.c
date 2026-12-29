/* queries.c -- what an OpenGL ES 2.0 program asks its driver before drawing, one answer a line: the strings, the
 * limits, the state ES 2.0 defines, glGetShaderPrecisionFormat, and the errors a wrong name or a binary shader sets.
 * Called with a current ES 2.0 context: by oracle.c in Mesa's, by main.c in PRISM's (tools/gate-gles2.mjs). */
#include <GLES2/gl2.h>
#include <stdio.h>

static void ints(const char *name, GLenum p, int n) {
  GLint v[64];
  int i;
  for (i = 0; i < 64; i++) v[i] = -7;
  glGetIntegerv(p, v);
  printf("%s", name);
  for (i = 0; i < n; i++) printf(" %d", v[i]);
  printf(" err=0x%x\n", glGetError());
}
static void floats(const char *name, GLenum p, int n) {
  GLfloat v[4] = { -7, -7, -7, -7 };
  int i;
  glGetFloatv(p, v);
  printf("%s", name);
  for (i = 0; i < n; i++) printf(" %g", v[i]);
  printf(" err=0x%x\n", glGetError());
}

/* A 2 x 2 texture of a 16-bit packed type, its top right texel replaced by glTexSubImage2D, read back through a
 * framebuffer as RGBA bytes; then the type with the format it does not pack, which must be refused. */
static void packed(const char *name, GLenum format, GLenum type, GLenum wrong) {
  static const GLushort four[4] = { 0xF800, 0x07E0, 0x001F, 0x8421 }, one = 0x5A5A;
  GLuint t, fb;
  unsigned char px[16];
  int i;
  glGenTextures(1, &t);
  glBindTexture(GL_TEXTURE_2D, t);
  glPixelStorei(GL_UNPACK_ALIGNMENT, 2);
  glTexImage2D(GL_TEXTURE_2D, 0, format, 2, 2, 0, format, type, four);
  glTexSubImage2D(GL_TEXTURE_2D, 0, 1, 1, 1, 1, format, type, &one);
  glTexParameteri(GL_TEXTURE_2D, GL_TEXTURE_MIN_FILTER, GL_NEAREST);
  glGenFramebuffers(1, &fb);
  glBindFramebuffer(GL_FRAMEBUFFER, fb);
  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, t, 0);
  for (i = 0; i < 16; i++) px[i] = 7;
  glPixelStorei(GL_PACK_ALIGNMENT, 1);
  glReadPixels(0, 0, 2, 2, GL_RGBA, GL_UNSIGNED_BYTE, px);
  printf("%s", name);
  for (i = 0; i < 16; i++) printf(" %d", px[i]);
  printf(" err=0x%x\n", glGetError());
  glBindFramebuffer(GL_FRAMEBUFFER, 0);
  glTexImage2D(GL_TEXTURE_2D, 0, wrong, 2, 2, 0, wrong, type, four);
  printf("%s_wrong_format err=0x%x\n", name, glGetError());
  glTexSubImage2D(GL_TEXTURE_2D, 0, 0, 0, 1, 1, wrong, type, &one);
  printf("%s_wrong_format_sub err=0x%x\n", name, glGetError());
  glDeleteFramebuffers(1, &fb);
  glDeleteTextures(1, &t);
  glPixelStorei(GL_UNPACK_ALIGNMENT, 4);
}

void queries(void) {
  static const GLenum stages[] = { GL_VERTEX_SHADER, GL_FRAGMENT_SHADER };
  static const GLenum kinds[] = { GL_LOW_FLOAT, GL_MEDIUM_FLOAT, GL_HIGH_FLOAT, GL_LOW_INT, GL_MEDIUM_INT, GL_HIGH_INT };
  GLint n = 0, range[2], bits, i, j;
  GLboolean b = 7;
  GLuint sh;
  unsigned char blob[4] = { 1, 2, 3, 4 };
  printf("version %s\n", (const char *)glGetString(GL_VERSION));
  printf("glsl %s\n", (const char *)glGetString(GL_SHADING_LANGUAGE_VERSION));
  printf("strings err=0x%x\n", glGetError());
  /* the limits */
  ints("max_vertex_attribs", GL_MAX_VERTEX_ATTRIBS, 1);
  ints("max_vertex_uniform_vectors", GL_MAX_VERTEX_UNIFORM_VECTORS, 1);
  ints("max_varying_vectors", GL_MAX_VARYING_VECTORS, 1);
  ints("max_fragment_uniform_vectors", GL_MAX_FRAGMENT_UNIFORM_VECTORS, 1);
  ints("max_combined_texture_image_units", GL_MAX_COMBINED_TEXTURE_IMAGE_UNITS, 1);
  ints("max_vertex_texture_image_units", GL_MAX_VERTEX_TEXTURE_IMAGE_UNITS, 1);
  ints("max_texture_image_units", GL_MAX_TEXTURE_IMAGE_UNITS, 1);
  ints("max_texture_size", GL_MAX_TEXTURE_SIZE, 1);
  ints("max_cube_map_texture_size", GL_MAX_CUBE_MAP_TEXTURE_SIZE, 1);
  ints("max_renderbuffer_size", GL_MAX_RENDERBUFFER_SIZE, 1);
  /* the formats: compressed ones a program may then upload, binary shaders none */
  glGetIntegerv(GL_NUM_COMPRESSED_TEXTURE_FORMATS, &n);
  printf("num_compressed_texture_formats %d err=0x%x\n", n, glGetError());
  ints("compressed_texture_formats", GL_COMPRESSED_TEXTURE_FORMATS, n);
  ints("num_shader_binary_formats", GL_NUM_SHADER_BINARY_FORMATS, 1);
  glGetBooleanv(GL_SHADER_COMPILER, &b);
  printf("shader_compiler %d err=0x%x\n", b, glGetError());
  /* the state ES 2.0 defines at start */
  ints("implementation_color_read", GL_IMPLEMENTATION_COLOR_READ_FORMAT, 1);
  ints("implementation_color_read_type", GL_IMPLEMENTATION_COLOR_READ_TYPE, 1);
  ints("framebuffer_binding", GL_FRAMEBUFFER_BINDING, 1);
  ints("current_program", GL_CURRENT_PROGRAM, 1);
  ints("active_texture", GL_ACTIVE_TEXTURE, 1);
  floats("depth_range", GL_DEPTH_RANGE, 2);
  floats("depth_clear_value", GL_DEPTH_CLEAR_VALUE, 1);
  /* the float forms ES 2.0 has instead of the doubles */
  glClearDepthf(0.25f);
  floats("clear_depthf", GL_DEPTH_CLEAR_VALUE, 1);
  glDepthRangef(0.25f, 0.75f);
  floats("depth_rangef", GL_DEPTH_RANGE, 2);
  /* precision: each kind in each stage */
  for (i = 0; i < 2; i++)
    for (j = 0; j < 6; j++) {
      range[0] = range[1] = bits = -7;
      glGetShaderPrecisionFormat(stages[i], kinds[j], range, &bits);
      printf("precision %d %d %d %d %d err=0x%x\n", i, j, range[0], range[1], bits, glGetError());
    }
  glReleaseShaderCompiler();
  printf("release_shader_compiler err=0x%x\n", glGetError());
  /* the errors: a name no glGet knows, a binary shader in a format there is none of */
  ints("unknown_name", 0x1234, 1);
  sh = glCreateShader(GL_VERTEX_SHADER);
  glShaderBinary(1, &sh, 0x1234, blob, 4);
  printf("shader_binary err=0x%x\n", glGetError());
  glDeleteShader(sh);
  packed("texels_565", GL_RGB, GL_UNSIGNED_SHORT_5_6_5, GL_RGBA);
  packed("texels_4444", GL_RGBA, GL_UNSIGNED_SHORT_4_4_4_4, GL_RGB);
  packed("texels_5551", GL_RGBA, GL_UNSIGNED_SHORT_5_5_5_1, GL_RGB);
  printf("end err=0x%x\n", glGetError());
}
