// gate-gl-abi.mjs — every constant PRISM's <GL/gl.h> and <GL/glx.h> define, held to Mesa's.
//
// src/env/headers-gl.js transcribes OpenGL 1.1's values. A slip there (GL_QUAD_STRIP 7 for 8) would
// not fail to compile; it would draw the wrong primitive. So each #define PRISM declares is printed
// by a program compiled against Mesa's own header in the oracle container, and must be equal; and
// the types PRISM declares must have the sizes Mesa's do on i386.
import { GL_H, GLX_H } from '../src/env/headers-gl.js';
import { GLES_H, GLES_EXT_H, GLES2_H } from '../src/env/headers-gles.js';
import { up, put, sh } from './oracle.mjs';

const names = [...(GL_H + GLX_H).matchAll(/^#define\s+(GLX?_[A-Z0-9_]+)\s+(\S+)/gm)].map((m) => [m[1], Number(m[2])]);
const types = ['GLenum', 'GLboolean', 'GLbitfield', 'GLbyte', 'GLshort', 'GLint', 'GLsizei', 'GLubyte', 'GLushort', 'GLuint', 'GLfloat', 'GLclampf', 'GLdouble', 'GLclampd'];
const sizeOf = { GLenum: 4, GLboolean: 1, GLbitfield: 4, GLbyte: 1, GLshort: 2, GLint: 4, GLsizei: 4, GLubyte: 1, GLushort: 2, GLuint: 4, GLfloat: 4, GLclampf: 4, GLdouble: 8, GLclampd: 8 };
const mine = new Map(GL_H.matchAll(/^typedef\s+(.+?)\s+(GL\w+);/gm).map((m) => [m[2], m[1]]));

up();
// long long, not long: on i386 a long is 32 bits and GL_ALL_ATTRIB_BITS (0xFFFFFFFF) would print as -1.
put('glabi.c', `#include <GL/gl.h>\n#include <GL/glx.h>\n#include <stdio.h>\nint main(void) {\n${names.map(([n]) => `  printf("%s %lld\\n", "${n}", (long long)(${n}));`).join('\n')}\n${types.map((t) => `  printf("%s %d\\n", "${t}", (int)sizeof(${t}));`).join('\n')}\n  return 0;\n}\n`);
const r = sh('cd /work && gcc -o glabi glabi.c && ./glabi');
if (r.code !== 0) throw new Error(r.stderr || r.stdout);
const mesa = new Map(r.stdout.trim().split('\n').map((l) => { const [k, v] = l.split(' '); return [k, Number(v)]; }));

let bad = 0;
const wrong = names.filter(([n, v]) => mesa.get(n) !== v);
if (wrong.length) { bad++; for (const [n, v] of wrong) console.log(` BAD  ${n}: prism ${v}  mesa ${mesa.get(n)}`); }
else console.log(`  ok   ${names.length} of ${names.length} constants equal Mesa's`);
// The C types PRISM gives, sized by PRISM's own i386 model (sizeOf above is that model's table).
const i386 = { 'unsigned int': 4, 'unsigned char': 1, 'signed char': 1, short: 2, int: 4, 'unsigned short': 2, float: 4, double: 8, void: 0 };
const typeBad = types.filter((t) => i386[mine.get(t)] !== mesa.get(t) || sizeOf[t] !== mesa.get(t));
if (typeBad.length) { bad++; for (const t of typeBad) console.log(` BAD  ${t}: prism ${mine.get(t)}  mesa sizeof ${mesa.get(t)}`); }
else console.log(`  ok   ${types.length} of ${types.length} types have Mesa's sizes`);
// The control: the check must be able to fail -- one constant off by one is caught.
const mutated = names.map(([n, v], i) => [n, i === 0 ? v + 1 : v]);
const caught = mutated.filter(([n, v]) => mesa.get(n) !== v).length === 1;
if (!caught) bad++;
console.log(`${caught ? '  ok ' : ' BAD '}  control: the same comparison finds one constant off by one`);
/*
 * <GLES/gl.h> and <GLES/glext.h> (src/env/headers-gles.js): the values they add, against Mesa's OpenGL ES 1.1 headers,
 * and GLfixed's size. A separate program: ES's headers and desktop GL's are not included together there.
 */
const esNames = [...(GLES_H + GLES_EXT_H).matchAll(/^#define\s+(GL_[A-Z0-9_]+)\s+(0x[0-9A-F]+|\d+)\s*$/gm)].map((m) => [m[1], Number(m[2])]);
put('glesabi.c', `#define GL_GLEXT_PROTOTYPES\n#include <GLES/gl.h>\n#include <GLES/glext.h>\n#include <stdio.h>\nint main(void) {\n${esNames.map(([n]) => `#ifdef ${n}\n  printf("%s %lld\\n", "${n}", (long long)(${n}));\n#endif`).join('\n')}\n  printf("GLfixed %d\\nGLclampx %d\\n", (int)sizeof(GLfixed), (int)sizeof(GLclampx));\n  return 0;\n}\n`);
const re = sh('cd /work && gcc -o glesabi glesabi.c && ./glesabi');
if (re.code !== 0) throw new Error(re.stderr || re.stdout);
const esMesa = new Map(re.stdout.trim().split('\n').map((l) => { const [k, v] = l.split(' '); return [k, Number(v)]; }));
const esWrong = esNames.filter(([n, v]) => esMesa.get(n) !== v);
if (esWrong.length) { bad++; for (const [n, v] of esWrong) console.log(` BAD  ${n}: prism ${v}  mesa ${esMesa.get(n) ?? 'not defined'}`); }
else console.log(`  ok   ${esNames.length} of ${esNames.length} OpenGL ES constants equal Mesa's`);
const fixedOk = esMesa.get('GLfixed') === 4 && esMesa.get('GLclampx') === 4 && /typedef khronos_int32_t GLfixed;/.test(GLES_H + GLES_EXT_H) && /typedef khronos_int32_t GLclampx;/.test(GLES_H + GLES_EXT_H);
if (!fixedOk) bad++;
console.log(`${fixedOk ? '  ok ' : ' BAD '}  GLfixed and GLclampx: an int, as Mesa's are 4 bytes`);
// <GLES2/gl2.h>: the values it adds to desktop GL's, against Mesa's OpenGL ES 2.0 header, likewise apart.
const es2Names = [...GLES2_H.matchAll(/^#define\s+(GL_[A-Z0-9_]+)\s+(0x[0-9A-F]+|\d+)\s*$/gm)].map((m) => [m[1], Number(m[2])]);
put('gles2abi.c', `#include <GLES2/gl2.h>\n#include <stdio.h>\nint main(void) {\n${es2Names.map(([n]) => `#ifdef ${n}\n  printf("%s %lld\\n", "${n}", (long long)(${n}));\n#endif`).join('\n')}\n  return 0;\n}\n`);
const r2 = sh('cd /work && gcc -o gles2abi gles2abi.c && ./gles2abi');
if (r2.code !== 0) throw new Error(r2.stderr || r2.stdout);
const es2Mesa = new Map(r2.stdout.trim().split('\n').map((l) => { const [k, v] = l.split(' '); return [k, Number(v)]; }));
const es2Wrong = es2Names.filter(([n, v]) => es2Mesa.get(n) !== v);
if (es2Wrong.length) { bad++; for (const [n, v] of es2Wrong) console.log(` BAD  ${n}: prism ${v}  mesa ${es2Mesa.get(n) ?? 'not defined'}`); }
else console.log(`  ok   ${es2Names.length} of ${es2Names.length} OpenGL ES 2.0 constants equal Mesa's`);
console.log(bad ? `\n${bad} WRONG` : "\nPRISM's <GL/gl.h>, <GLES/gl.h> and <GLES2/gl2.h> say what Mesa's says.");
process.exit(bad ? 1 : 0);
