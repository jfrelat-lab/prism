// gate-egl.mjs — EGL 1.4 on PRISM (src/env/egl.js) answers what an EGL program asks, as Mesa's EGL does.
//
// Three parts:
//   header   every value PRISM's <EGL/egl.h> defines, printed by a program built on Mesa's own header: equal.
//   queries  tests/egl/queries.c on Mesa's EGL (surfaceless, in the oracle container) and on PRISM's (tests/egl/main.c).
//            Each line is held one of four ways:
//              same    Mesa's, to the character (errors, the state each call leaves);
//              form    the version: Mesa's is 1.5, PRISM's must say 1.4;
//              rules   the configurations: each side's own table (its "config" lines) and, for every eglChooseConfig,
//                      exactly the configurations EGL 1.4's Table 3.4 matches, in 3.4.1's order (egl.js's
//                      chooseConfigs) -- Mesa's 70 configurations held to the same rules, so the rules are Mesa's too
//                      (its float ones left out unless asked, EGL_EXT_pixel_format_float's default);
//              spec    eglCreatePbufferFromClientBuffer of a type that is not EGL_OPENVG_IMAGE: EGL_BAD_PARAMETER, as
//                      3.5.3 says; Mesa's surfaceless platform answers EGL_BAD_ALLOC (it has no such surfaces at all).
//   window   what Mesa's surfaceless EGL has not: a window of PRISM's (64 x 48), its errors and size, and the two
//            frames its eglSwapBuffers shows (green, then red).
//
// CONTROLS, red: eglChooseConfig writing its configurations in the reverse order (order), eglMakeCurrent taking a draw
// surface without a read one (drawonly), a window's eglSwapBuffers showing nothing (swap), glClear doing nothing, so the
// frames are not green and red (frames); and the rules themselves
// with the depth sorted larger first, which Mesa's choices must then fail (rules).
//
//   node tools/gate-egl.mjs
import { readFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTarget } from '../src/target.js';
import { EGL_H } from '../src/env/headers-egl.js';
import { chooseConfigs, wantedConfig } from '../src/env/egl.js';
import { up, put, sh } from './oracle.mjs';
import { refCached } from './ref-cache.mjs';
import { guestOf } from '../src/runtime/guest.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), DIR = join(ROOT, 'tests/egl');
const queriesC = readFileSync(join(DIR, 'queries.c'), 'utf8'), oracleC = readFileSync(join(DIR, 'oracle.c'), 'utf8');
let failed = 0;
const report = (ok, what, detail) => { if (!ok) failed++; console.log(` ${ok ? 'ok ' : 'BAD'}  ${what.padEnd(48)} ${detail}`); };

// ---- header ----
up();
const names = [...EGL_H.matchAll(/^#define\s+(EGL_\w+)\s+(0x[0-9A-Fa-f]+|\d+)$/gm)].map((m) => [m[1], Number(m[2])]);
const abi = await refCached(['gate-egl abi', names.map(([n]) => n).join(' ')], () => {
  put('eglabi.c', `#include <EGL/egl.h>\n#include <stdio.h>\nint main(void) {\n${names.map(([n]) => `  printf("%s %lld\\n", "${n}", (long long)(${n}));`).join('\n')}\n  return 0;\n}\n`);
  const r = sh('cd /work && gcc -o eglabi eglabi.c && ./eglabi');
  return r.code === 0 ? { text: r.stdout } : { error: r.stderr || r.stdout };
});
if (abi.error) report(false, "Mesa's <EGL/egl.h>", abi.error.split('\n')[0]);
else {
  const mesa = new Map(abi.text.trim().split('\n').map((l) => { const [k, v] = l.split(' '); return [k, Number(v)]; }));
  const wrong = names.filter(([n, v]) => mesa.get(n) !== v);
  report(!wrong.length, `<EGL/egl.h>'s ${names.length} values`, wrong.length ? wrong.map(([n, v]) => `${n} ${v}, Mesa ${mesa.get(n)}`).join('; ') : "each Mesa's");
}

// ---- queries ----
const mesa = await refCached(['gate-egl', queriesC, oracleC], () => {
  const work = join(ROOT, '.oracle/egl');
  mkdirSync(work, { recursive: true });
  for (const f of ['queries.c', 'oracle.c']) copyFileSync(join(DIR, f), join(work, f));
  const r = sh('cd /work/egl && gcc -O1 -o oracle oracle.c queries.c -lEGL -lGLESv2 && EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1 ./oracle 2>/dev/null');
  return r.code === 0 ? { text: r.stdout } : { error: r.stderr || r.stdout };
});
if (mesa.error) { report(false, "Mesa's answers", mesa.error.split('\n')[0]); process.exit(1); }

const W = 64, H = 48;
const target = { name: 'egl', dir: 'tests/egl', units: { list: ['queries.c', 'main.c'] }, compile: { memory: 16 }, env: ['stdio', 'gl', 'gles2', 'egl'] };
/** PRISM's answers and frames, or { error }; `mutate(M)` breaks something first, for a control. */
function answers(mutate) {
  const frames = [];
  let p;
  try {
    ({ program: p } = buildTarget(target, { root: ROOT, envExtra: { egl: { width: W, height: H, frames: [0, 1], onFrame: (n, px, w, h) => { frames[n] = { px: px.slice(), w, h }; } } } }));
  } catch (e) { return { error: e.message.split('\n').slice(0, 6).join(' | ') }; }
  mutate?.(p.M);
  try { return { text: p.run(['egl']).stdout, frames }; } catch (e) { return { error: e.message.split('\n')[0] }; }
}

/** The lines of an answer: "config" lines as a table, "choose" lines by name, the others by their first word. */
function parse(text) {
  const out = { lines: new Map(), configs: [], chosen: new Map(), attrs: [] };
  for (const l of text.trim().split('\n')) {
    const w = l.split(' ');
    if (w[0] === 'attrs') out.attrs = w.slice(1).map(Number);
    else if (w[0] === 'config') out.configs.push(Object.fromEntries(w.slice(1).map((v, i) => [out.attrs[i], Number(v)])));
    else if (w[0] === 'choose') {
      const [list, rest] = l.slice(`choose ${w[1]}`.length).split('|').map((x) => x.trim().split(' ').filter(Boolean).map(Number));
      const pairs = []; for (let i = 0; i < list.length; i += 2) pairs.push([list[i], list[i + 1]]);
      out.chosen.set(w[1], { pairs, ret: rest[0], err: rest[1], n: rest[2], ids: rest.slice(3), text: l });
    } else out.lines.set(w[0], w.slice(1).join(' '));
  }
  return out;
}
// What each eglChooseConfig of queries.c must answer: the list's size (256, none for count_only, 2 for first_two).
const SIZE = { count_only: -1, first_two: 2 };
/** The choices of `side` held to the rules over its own table; `sort` reorders the rules' answer (the rules control). */
function badChoices(side, sort = (x) => x) {
  const bad = [];
  for (const [name, c] of side.chosen) {
    const errText = side.chosen.get(name).text.match(/err=0x[0-9a-f]+/)[0];
    const want = wantedConfig(c.pairs);
    if (typeof want === 'number') { if (c.ret !== 0 || errText !== `err=0x${want.toString(16)}`) bad.push(`${name}: ${c.text}`); continue; }
    // EGL_EXT_pixel_format_float's attribute defaults to EGL_COLOR_COMPONENT_TYPE_FIXED_EXT: a float configuration
    // (Mesa's 16-bit ones) is chosen only when asked for; PRISM's table has no such attribute (-7).
    const fixed = side.configs.filter((x) => x[0x3339] !== 0x333b);
    const ids = sort(chooseConfigs(fixed, want)).map((x) => x[0x3028]);   // EGL_CONFIG_ID
    const size = SIZE[name] ?? 256, expect = size < 0 ? [] : ids.slice(0, size), n = size < 0 ? ids.length : expect.length;
    if (c.ret !== 1 || errText !== 'err=0x3000' || c.n !== n || c.ids.join(' ') !== expect.join(' ')) bad.push(`${name}: got ${c.n} [${c.ids.slice(0, 8).join(' ')}${c.ids.length > 8 ? ' ...' : ''}], rules ${n} [${expect.slice(0, 8).join(' ')}${expect.length > 8 ? ' ...' : ''}]`);
  }
  return bad;
}
const M_ = parse(mesa.text);
const SPEC = { client_buffer: '0 err=0x300c' };
const WINDOW = {
  window_configs: '1 err=0x3000', window_visual: '2 err=0x3000', window_null: '0 err=0x300b', window: '1 err=0x3000', window_twice: '0 err=0x3003',
  window_width: `${W} err=0x3000`, window_height: `${H} err=0x3000`, window_render_buffer: `${0x3085} err=0x3000`, window_largest_untouched: '-7 err=0x3000',
  window_current: '1 err=0x3000', window_swap: '1 err=0x3000', window_swap_again: '1 err=0x3000', window_swap_not_current: '0 err=0x300d',
};
/** Every way PRISM's answer `r` is not what it should be, as a list of lines. */
function wrong(r) {
  if (r.error) return [r.error];
  const g = parse(r.text), bad = [];
  for (const [k, want] of M_.lines) {
    const got = g.lines.get(k);
    if (got === undefined) { bad.push(`${k}: no answer`); continue; }
    const good = k === 'init_minor' ? got === '4' : k === 'version' ? /^1\.4( |$)/.test(got) && /^1\.\d/.test(want)
      : k === 'configs_total' ? Number(got) === g.configs.length : SPEC[k] ? got === SPEC[k] : got === want;
    if (!good) bad.push(`${k}: "${got}", Mesa "${want}"`);
  }
  if (g.attrs.join(' ') !== M_.attrs.join(' ')) bad.push('attrs differ');
  for (const k of M_.chosen.keys()) if (!g.chosen.has(k)) bad.push(`choose ${k}: no answer`);
  bad.push(...badChoices(g));
  for (const [k, want] of Object.entries(WINDOW)) if (g.lines.get(k) !== want) bad.push(`${k}: "${g.lines.get(k)}", wanted "${want}"`);
  [[0, 255, 0], [255, 0, 0]].forEach((rgb, n) => {
    const f = r.frames[n];
    if (!f) { bad.push(`frame ${n}: none shown`); return; }
    let off = 0; for (let i = 0; i < f.w * f.h; i++) if (f.px[4 * i] !== rgb[0] || f.px[4 * i + 1] !== rgb[1] || f.px[4 * i + 2] !== rgb[2]) off++;
    if (f.w !== W || f.h !== H || off) bad.push(`frame ${n}: ${f.w} x ${f.h}, ${off} pixels not ${rgb.join(',')}`);
  });
  return bad;
}

const mesaBad = badChoices(M_);
report(!mesaBad.length, `Mesa's ${M_.chosen.size} choices over its ${M_.configs.length} configurations`, mesaBad.length ? mesaBad[0] : "EGL 1.4's rules, every one");
const mine = answers(), bad = wrong(mine);
report(!bad.length, `PRISM's answers`, bad.length ? `${bad.length}: ${bad.slice(0, 4).join('; ')}` : `${M_.lines.size} as Mesa's, ${M_.chosen.size} choices by the rules, the window and its 2 frames`);

const wrap = (M, name, f) => { const g = M.rt[name]; M.rt[name] = (...a) => f(g, ...a); };
const CONTROLS = {
  order: (M) => wrap(M, 'eglChooseConfig', (g, d, list, out, size, count) => {
    const r = g(d, list, out, size, count), G = guestOf(M), n = count ? G.get32(count) : 0;
    if (r === 1 && out && n > 1) { const ids = Array.from({ length: n }, (_, i) => G.get32(out + 4 * i)).reverse(); ids.forEach((v, i) => G.set32(out + 4 * i, v)); }
    return r;
  }),
  drawonly: (M) => wrap(M, 'eglMakeCurrent', (g, d, draw, read, x) => g(d, draw, read || draw, x)),
  swap: (M) => wrap(M, 'eglSwapBuffers', () => 1),
  frames: (M) => wrap(M, 'glClear', () => {}),
};
for (const [name, mutate] of Object.entries(CONTROLS)) {
  const b = wrong(answers(mutate));
  report(b.length > 0, `control: ${name}`, b.length ? `red (${b[0].slice(0, 70)})` : 'STILL GREEN');
}
const deeper = badChoices(M_, (x) => [...x].sort((a, b) => b[12325] - a[12325]));
report(deeper.length > 0, 'control: rules', deeper.length ? `red (Mesa fails ${deeper.length} of ${M_.chosen.size})` : 'STILL GREEN');

console.log(failed ? `\ngate-egl: ${failed} BAD` : "\ngate-egl: PRISM's EGL answers what an EGL program asks, as Mesa's does.");
process.exit(failed ? 1 : 0);
