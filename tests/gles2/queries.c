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

/* What a program reads back of the state it set (Unity's player asks each): the stencil state of each face after
 * glStencil*Separate, a texture parameter set by glTexParameteriv, a uniform as glUniform* left it (and one never
 * set), a generic attribute's array and current value, and a framebuffer's attachments. */
static void readback(void) {
  static const char *vs = "attribute vec4 pos; uniform mat2 m; uniform ivec3 iv; void main() { gl_Position = pos + vec4(m[0], m[1]) + vec4(iv, 0); }";
  static const char *fs = "precision mediump float; uniform vec4 col; uniform float unset; void main() { gl_FragColor = col + vec4(unset); }";
  static const GLfloat m2[4] = { 1, 2, 3, 4 }, v4[4] = { 0.5f, -1, 2, 8 }, cur[4] = { 1, 2, 3, 4 };
  static const GLint i3[3] = { 7, -3, 9 }, wrap = GL_MIRRORED_REPEAT;
  static const GLushort data[8] = { 0 };
  GLint v[16], i;
  GLfloat f[16];
  GLuint prog, sh[2], buf, fb, rb, tex;
  void *ptr = 0;
  glStencilFuncSeparate(GL_BACK, GL_LESS, 3, 0xf0);
  glStencilOpSeparate(GL_FRONT, GL_INCR, GL_DECR, GL_INVERT);
  glStencilMaskSeparate(GL_BACK, 0x0f);
  ints("stencil_front", GL_STENCIL_FUNC, 1); ints("stencil_ref", GL_STENCIL_REF, 1); ints("stencil_value_mask", GL_STENCIL_VALUE_MASK, 1);
  ints("stencil_fail", GL_STENCIL_FAIL, 1); ints("stencil_pass_depth_fail", GL_STENCIL_PASS_DEPTH_FAIL, 1); ints("stencil_pass_depth_pass", GL_STENCIL_PASS_DEPTH_PASS, 1);
  ints("stencil_writemask", GL_STENCIL_WRITEMASK, 1);
  ints("stencil_back_func", GL_STENCIL_BACK_FUNC, 1); ints("stencil_back_ref", GL_STENCIL_BACK_REF, 1); ints("stencil_back_value_mask", GL_STENCIL_BACK_VALUE_MASK, 1);
  ints("stencil_back_fail", GL_STENCIL_BACK_FAIL, 1); ints("stencil_back_pass_depth_fail", GL_STENCIL_BACK_PASS_DEPTH_FAIL, 1);
  ints("stencil_back_pass_depth_pass", GL_STENCIL_BACK_PASS_DEPTH_PASS, 1); ints("stencil_back_writemask", GL_STENCIL_BACK_WRITEMASK, 1);
  glStencilFuncSeparate(0x1234, GL_LESS, 3, 0xf0);
  printf("stencil_bad_face err=0x%x\n", glGetError());
  glStencilFunc(GL_GEQUAL, 5, 0x3c);
  ints("stencil_both_func", GL_STENCIL_FUNC, 1); ints("stencil_both_back_func", GL_STENCIL_BACK_FUNC, 1); ints("stencil_both_back_ref", GL_STENCIL_BACK_REF, 1);
  glGenTextures(1, &tex); glBindTexture(GL_TEXTURE_2D, tex);
  glTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, &wrap);
  glGetTexParameteriv(GL_TEXTURE_2D, GL_TEXTURE_WRAP_S, v);
  printf("tex_parameteriv 0x%x err=0x%x\n", v[0], glGetError());
  prog = glCreateProgram();
  sh[0] = glCreateShader(GL_VERTEX_SHADER); glShaderSource(sh[0], 1, &vs, 0); glCompileShader(sh[0]);
  sh[1] = glCreateShader(GL_FRAGMENT_SHADER); glShaderSource(sh[1], 1, &fs, 0); glCompileShader(sh[1]);
  glAttachShader(prog, sh[0]); glAttachShader(prog, sh[1]); glLinkProgram(prog); glUseProgram(prog);
  glUniformMatrix2fv(glGetUniformLocation(prog, "m"), 1, GL_FALSE, m2);
  glUniform3iv(glGetUniformLocation(prog, "iv"), 1, i3);
  glUniform4fv(glGetUniformLocation(prog, "col"), 1, v4);
  for (i = 0; i < 16; i++) f[i] = -7;
  glGetUniformfv(prog, glGetUniformLocation(prog, "m"), f);
  printf("uniform_mat2 %g %g %g %g err=0x%x\n", f[0], f[1], f[2], f[3], glGetError());
  glGetUniformfv(prog, glGetUniformLocation(prog, "col"), f);
  printf("uniform_vec4 %g %g %g %g err=0x%x\n", f[0], f[1], f[2], f[3], glGetError());
  for (i = 0; i < 16; i++) v[i] = -7;
  glGetUniformiv(prog, glGetUniformLocation(prog, "iv"), v);
  printf("uniform_ivec3 %d %d %d err=0x%x\n", v[0], v[1], v[2], glGetError());
  f[0] = -7;
  glGetUniformfv(prog, glGetUniformLocation(prog, "unset"), f);
  printf("uniform_unset %g err=0x%x\n", f[0], glGetError());
  /* attribute 1: a buffer's at offset 12, then attribute 2 from the program's memory, and attribute 3's current value */
  glGenBuffers(1, &buf); glBindBuffer(GL_ARRAY_BUFFER, buf); glBufferData(GL_ARRAY_BUFFER, sizeof data, data, GL_STATIC_DRAW);
  glVertexAttribPointer(1, 3, GL_UNSIGNED_SHORT, GL_TRUE, 6, (const void *)12); glEnableVertexAttribArray(1);
  for (i = 0; i < 16; i++) v[i] = -7;
  glGetVertexAttribiv(1, GL_VERTEX_ATTRIB_ARRAY_ENABLED, v); glGetVertexAttribiv(1, GL_VERTEX_ATTRIB_ARRAY_SIZE, v + 1);
  glGetVertexAttribiv(1, GL_VERTEX_ATTRIB_ARRAY_STRIDE, v + 2); glGetVertexAttribiv(1, GL_VERTEX_ATTRIB_ARRAY_TYPE, v + 3);
  glGetVertexAttribiv(1, GL_VERTEX_ATTRIB_ARRAY_NORMALIZED, v + 4); glGetVertexAttribiv(1, GL_VERTEX_ATTRIB_ARRAY_BUFFER_BINDING, v + 5);
  printf("attrib_array %d %d %d 0x%x %d %d err=0x%x\n", v[0], v[1], v[2], v[3], v[4], v[5] == (GLint)buf, glGetError());
  glGetVertexAttribPointerv(1, GL_VERTEX_ATTRIB_ARRAY_POINTER, &ptr);
  printf("attrib_pointer_offset %ld err=0x%x\n", (long)ptr, glGetError());
  glBindBuffer(GL_ARRAY_BUFFER, 0);
  glVertexAttribPointer(2, 2, GL_FLOAT, GL_FALSE, 0, cur);
  glGetVertexAttribPointerv(2, GL_VERTEX_ATTRIB_ARRAY_POINTER, &ptr);
  printf("attrib_pointer_client %d err=0x%x\n", ptr == (void *)cur, glGetError());
  glVertexAttrib4fv(3, cur);
  for (i = 0; i < 4; i++) f[i] = -7;
  glGetVertexAttribfv(3, GL_CURRENT_VERTEX_ATTRIB, f);
  printf("attrib_current %g %g %g %g err=0x%x\n", f[0], f[1], f[2], f[3], glGetError());
  glGetVertexAttribiv(3, GL_VERTEX_ATTRIB_ARRAY_ENABLED, v);
  printf("attrib_off %d err=0x%x\n", v[0], glGetError());
  glGetVertexAttribiv(3, 0x1234, v);
  printf("attrib_bad_name err=0x%x\n", glGetError());
  glDisableVertexAttribArray(1); glUseProgram(0);
  /* a framebuffer: a texture's level 0 as its colour, a renderbuffer as its depth, nothing as its stencil */
  glTexImage2D(GL_TEXTURE_2D, 0, GL_RGBA, 4, 4, 0, GL_RGBA, GL_UNSIGNED_BYTE, 0);
  glGenFramebuffers(1, &fb); glBindFramebuffer(GL_FRAMEBUFFER, fb);
  glFramebufferTexture2D(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_TEXTURE_2D, tex, 0);
  glGenRenderbuffers(1, &rb); glBindRenderbuffer(GL_RENDERBUFFER, rb); glRenderbufferStorage(GL_RENDERBUFFER, GL_DEPTH_COMPONENT16, 4, 4);
  glFramebufferRenderbuffer(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_RENDERBUFFER, rb);
  for (i = 0; i < 16; i++) v[i] = -7;
  glGetFramebufferAttachmentParameteriv(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE, v);
  glGetFramebufferAttachmentParameteriv(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_FRAMEBUFFER_ATTACHMENT_OBJECT_NAME, v + 1);
  glGetFramebufferAttachmentParameteriv(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL, v + 2);
  glGetFramebufferAttachmentParameteriv(GL_FRAMEBUFFER, GL_COLOR_ATTACHMENT0, GL_FRAMEBUFFER_ATTACHMENT_TEXTURE_CUBE_MAP_FACE, v + 3);
  printf("fb_color 0x%x %d %d %d err=0x%x\n", v[0], v[1] == (GLint)tex, v[2], v[3], glGetError());
  glGetFramebufferAttachmentParameteriv(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE, v);
  glGetFramebufferAttachmentParameteriv(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_FRAMEBUFFER_ATTACHMENT_OBJECT_NAME, v + 1);
  printf("fb_depth 0x%x %d err=0x%x\n", v[0], v[1] == (GLint)rb, glGetError());
  glGetFramebufferAttachmentParameteriv(GL_FRAMEBUFFER, GL_STENCIL_ATTACHMENT, GL_FRAMEBUFFER_ATTACHMENT_OBJECT_TYPE, v);
  printf("fb_stencil_none 0x%x err=0x%x\n", v[0], glGetError());
  glGetFramebufferAttachmentParameteriv(GL_FRAMEBUFFER, GL_DEPTH_ATTACHMENT, GL_FRAMEBUFFER_ATTACHMENT_TEXTURE_LEVEL, v);
  printf("fb_level_of_renderbuffer err=0x%x\n", glGetError());
  glBindFramebuffer(GL_FRAMEBUFFER, 0);
  glDeleteFramebuffers(1, &fb); glDeleteRenderbuffers(1, &rb); glDeleteTextures(1, &tex); glDeleteBuffers(1, &buf);
  glDeleteShader(sh[0]); glDeleteShader(sh[1]); glDeleteProgram(prog);
}

/* The rest of gl2.h's entries: the blend colour (kept and clamped; gate-gl-scenes' blend-constant draws with it), the sample coverage, a
 * program's attached shaders, a buffer's size and usage, a renderbuffer's size and bits. */
static void rest(void) {
  static const char *vs = "attribute vec2 p; void main() { gl_Position = vec4(p, 0.0, 1.0); }";
  static const char *fs = "precision mediump float; void main() { gl_FragColor = vec4(1.0, 0.5, 1.0, 1.0); }";
  static const GLfloat quad[8] = { -1, -1, 1, -1, -1, 1, 1, 1 };
  GLint v[16], i, n;
  GLuint prog, sh[2], ids[4], buf, rb;
  glBlendColor(0.25f, -0.5f, 0.75f, 1.5f);
  floats("blend_color", GL_BLEND_COLOR, 4); ints("blend_color_int", GL_BLEND_COLOR, 4);
  glSampleCoverage(0.5f, GL_TRUE);
  floats("sample_coverage_value", GL_SAMPLE_COVERAGE_VALUE, 1); ints("sample_coverage_invert", GL_SAMPLE_COVERAGE_INVERT, 1);
  glSampleCoverage(2.0f, GL_FALSE);
  floats("sample_coverage_clamped", GL_SAMPLE_COVERAGE_VALUE, 1);
  prog = glCreateProgram();
  sh[0] = glCreateShader(GL_VERTEX_SHADER); glShaderSource(sh[0], 1, &vs, 0); glCompileShader(sh[0]);
  sh[1] = glCreateShader(GL_FRAGMENT_SHADER); glShaderSource(sh[1], 1, &fs, 0); glCompileShader(sh[1]);
  n = -7; ids[0] = ids[1] = 0;
  glGetAttachedShaders(prog, 4, &n, ids);
  printf("attached_none %d err=0x%x\n", n, glGetError());
  glAttachShader(prog, sh[1]); glAttachShader(prog, sh[0]);
  glGetAttachedShaders(prog, 4, &n, ids);
  printf("attached %d %d %d err=0x%x\n", n, ids[0] == sh[1], ids[1] == sh[0], glGetError());
  ids[0] = ids[1] = 0;
  glGetAttachedShaders(prog, 1, &n, ids);
  printf("attached_max1 %d %d %d err=0x%x\n", n, ids[0] == sh[1], ids[1] == 0, glGetError());
  glGetAttachedShaders(prog, -1, &n, ids);
  printf("attached_negative err=0x%x\n", glGetError());
  /* a buffer: no buffer bound, then its size and usage */
  glGetBufferParameteriv(GL_ARRAY_BUFFER, GL_BUFFER_SIZE, v);
  printf("buffer_none err=0x%x\n", glGetError());
  glGenBuffers(1, &buf); glBindBuffer(GL_ARRAY_BUFFER, buf);
  for (i = 0; i < 16; i++) v[i] = -7;
  glGetBufferParameteriv(GL_ARRAY_BUFFER, GL_BUFFER_SIZE, v); glGetBufferParameteriv(GL_ARRAY_BUFFER, GL_BUFFER_USAGE, v + 1);
  printf("buffer_initial %d 0x%x err=0x%x\n", v[0], v[1], glGetError());
  glBufferData(GL_ARRAY_BUFFER, 24, quad, GL_DYNAMIC_DRAW);
  glGetBufferParameteriv(GL_ARRAY_BUFFER, GL_BUFFER_SIZE, v); glGetBufferParameteriv(GL_ARRAY_BUFFER, GL_BUFFER_USAGE, v + 1);
  printf("buffer_data %d 0x%x err=0x%x\n", v[0], v[1], glGetError());
  glGetBufferParameteriv(GL_ARRAY_BUFFER, 0x1234, v);
  printf("buffer_bad_name err=0x%x\n", glGetError());
  glBindBuffer(GL_ARRAY_BUFFER, 0);
  /* renderbuffers: one never given storage, then RGBA4, RGB565, DEPTH_COMPONENT16 and STENCIL_INDEX8 ones */
  glGenRenderbuffers(1, &rb); glBindRenderbuffer(GL_RENDERBUFFER, rb);
  for (i = 0; i < 16; i++) v[i] = -7;
  glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_WIDTH, v); glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_HEIGHT, v + 1);
  glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_INTERNAL_FORMAT, v + 2);
  printf("renderbuffer_initial %d %d 0x%x err=0x%x\n", v[0], v[1], v[2], glGetError());
  {
    static const GLenum formats[4] = { GL_RGBA4, GL_RGB565, GL_DEPTH_COMPONENT16, GL_STENCIL_INDEX8 };
    int k;
    for (k = 0; k < 4; k++) {
      glRenderbufferStorage(GL_RENDERBUFFER, formats[k], 5, 3);
      glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_WIDTH, v); glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_HEIGHT, v + 1);
      glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_INTERNAL_FORMAT, v + 2);
      glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_RED_SIZE, v + 3); glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_GREEN_SIZE, v + 4);
      glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_BLUE_SIZE, v + 5); glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_ALPHA_SIZE, v + 6);
      glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_DEPTH_SIZE, v + 7); glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_STENCIL_SIZE, v + 8);
      printf("renderbuffer_%d %d %d 0x%x %d %d %d %d %d %d err=0x%x\n", k, v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7], v[8], glGetError());
    }
  }
  glGetRenderbufferParameteriv(GL_RENDERBUFFER, 0x1234, v);
  printf("renderbuffer_bad_name err=0x%x\n", glGetError());
  glBindRenderbuffer(GL_RENDERBUFFER, 0);
  glGetRenderbufferParameteriv(GL_RENDERBUFFER, GL_RENDERBUFFER_WIDTH, v);
  printf("renderbuffer_none err=0x%x\n", glGetError());
  glDeleteRenderbuffers(1, &rb); glDeleteBuffers(1, &buf);
  glDeleteShader(sh[0]); glDeleteShader(sh[1]); glDeleteProgram(prog);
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
  readback();
  rest();
  printf("end err=0x%x\n", glGetError());
}
