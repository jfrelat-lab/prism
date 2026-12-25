// gate-pragma-position.mjs — a directive may sit between any two tokens, and the parser sees it.
//
// The preprocessor passes pragmas through rather than eating them, as gcc -E does and for the same
// reason: a pragma is a message to the COMPILER. So the parser meets `#pragma ...` as tokens, and
// has to step over the ones it does not recognise wherever a directive is allowed to be -- which is
// anywhere, a directive needing only a line of its own.
//
// There are three such places and all three are here, because two of them had nothing holding them
// and the third was missing outright until Keen Dreams' kd_play.c put a pragma between an `else`
// and the statement it governs. A pragma the parser DOES recognise must still work, which is the
// last case: #pragma pack(1) changes the layout of what follows, and a gate that only proved
// pragmas are skipped would be satisfied by a parser that skipped that one too.
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';

const run = (source) => {
  try {
    const p = compileProgram([{ file: 'pp.c', source }], {
      resolve: builtinHeaderResolver({}), memory: 8 * 1024 * 1024, collect: true,
    });
    const f = (p.failures ?? [])[0];
    return f ? `refused: ${f.message}` : 'compiles';
  } catch (e) { return `stopped: ${e.message.replace(/^pp\.c:\d+: /, '')}`; }
};

const cases = [
  ['at file scope', run('#pragma warn -pro\nint f(void) { return 1; }')],
  ['between a block\'s items', run('int f(void) { int a = 1;\n#pragma warn -pro\n return a; }')],
  ['between `else` and its statement',
    run('int f(int x) { int a = 0;\n if (x) a = 1;\n else\n#pragma warn -pro\n  a = 2;\n return a; }')],
  ['between `if (...)` and its statement',
    run('int f(int x) { int a = 0;\n if (x)\n#pragma warn -pro\n  a = 1;\n return a; }')],
  ['after a label', run('int f(void) { int a = 0;\n again:\n#pragma warn -pro\n a++;\n return a; }')],
  ['between `while (...)` and its body',
    run('int f(int n) { int a = 0;\n while (n--)\n#pragma warn -pro\n  a++;\n return a; }')],
];

let bad = 0;
for (const [what, got] of cases) {
  const ok = got === 'compiles';
  if (!ok) bad++;
  console.log(`${ok ? '  ok ' : ' BAD '} a pragma ${what.padEnd(36)} ${got}`);
}

// ...and one the parser must NOT merely skip. The sizes are the program's own answers: PRISM takes an array of -1
// elements without a word, so a probe declared with one says nothing.
const sizes = (pieces, options = {}) => {
  const source = pieces.map((p, k) => `${p}\nstruct s${k} { char c; int i; };\n`).join('')
    + pieces.map((_, k) => `int f${k}(void) { return sizeof(struct s${k}); }\n`).join('');
  try {
    const p = compileProgram([{ file: 'pp.c', source }], { resolve: builtinHeaderResolver({}), memory: 8 * 1024 * 1024, ...options });
    return pieces.map((_, k) => p.F[`f${k}`]()).join(' ');
  } catch (e) { return `stopped: ${e.message}`; }
};
// What i386 gcc answers, without an option and with -fpack-struct=1 (PRISM's `pack`, Watcom's /zp1): `pack()` goes
// back to the option, not to natural alignment. pack(0) is natural alignment, and a pop of nothing changes nothing.
const PACKS = ['', '#pragma pack(2)', '#pragma pack()', '#pragma pack(push, 4)', '#pragma pack()', '#pragma pack(pop)', '#pragma pack(0)', '#pragma pack(2)', '#pragma pack(pop)'];
// A DOS header that packs a structure of its own leaves the program's alone: Heretic's sound table, /zp1.
const WATCOM = { defines: { __WATCOMC__: '1100', __386__: '1' } };
const layouts = [
  ['the pack pragmas', sizes(PACKS), '8 6 8 8 8 8 8 6 6'],
  ['the pack pragmas under pack: 1', sizes(PACKS, { pack: 1 }), '5 6 5 8 5 5 8 6 6'],
  ["Watcom's <dos.h>", sizes(['#include <dos.h>'], WATCOM), '8'],
  ["Watcom's <dos.h> under pack: 1", sizes(['#include <dos.h>'], { ...WATCOM, pack: 1 }), '5'],
];
for (const [what, got, want] of layouts) {
  const ok = got === want;
  if (!ok) bad++;
  console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(45)} ${got}${ok ? '' : `, wanted ${want}`}`);
}

const total = cases.length + layouts.length;
console.log(bad ? `\n${bad} of ${total} WRONG`
  : `\na directive may sit between any two tokens, and pack() goes back to the build's own: ${total}/${total}`);
process.exit(bad ? 1 : 0);
