// anarch-assets.mjs — Anarch RE's asset tools (anarch-re/assets/*.c), compiled and run by PRISM as its build
// runs them: assets.mk's rules, each `target: assets/tool` followed by `assets/tool > $@ args...`. They turn
// the .qoi images and raw sounds into the C arrays game.h includes (images_*.txtdata, palette.txtdata,
// levels_data.h, sounds_data.h, touchcontrols_data.h). The outputs are compared with the same tools built by
// i386 gcc in the oracle (--check).
//
//   node tools/anarch-assets.mjs [--check | --red]   -> corpus/anarch-generated/<target>
import { readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { envHeaders, envBuiltins, buildEnv } from '../src/env/registry.js';

const PRISM = dirname(dirname(fileURLToPath(import.meta.url)));
const GAME = join(PRISM, 'corpus/anarch/src/app/jni/src/anarch-re');
const OUT = join(PRISM, 'corpus/anarch-generated');
const ENV = ['stdio'];
const CHECK = process.argv.includes('--check') || process.argv.includes('--red');
// --red: one byte of the first output changed after it is written, which --check must report
const RED = process.argv.includes('--red');

/** assets.mk's rules: { target, tool, args } in file order; comment lines inside a rule are make's, not the shell's. */
export function assetRules(text) {
  const rules = [];
  let cur = null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const head = /^([A-Za-z0-9_.]+):\s*assets\/(\S+)\s*$/.exec(lines[i]);
    if (head) { cur = { target: head[1], tool: head[2] }; continue; }
    if (!cur || !/^\t/.test(lines[i]) || /^\t\s*#/.test(lines[i])) continue;
    let cmd = '';
    for (; i < lines.length; i++) {
      const l = lines[i];
      if (/^\t\s*#/.test(l)) continue;
      cmd += ' ' + l.replace(/\\$/, '');
      if (!/\\$/.test(l)) break;
    }
    const words = [...cmd.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
    if (words[0] !== `assets/${cur.tool}` || words[1] !== '>' || words[2] !== '$@') throw new Error(`assets.mk: unexpected recipe for ${cur.target}: ${cmd}`);
    rules.push({ ...cur, args: words.slice(3) });
    cur = null;
  }
  return rules;
}

const builtin = builtinHeaderResolver(envHeaders(ENV));
const isFile = (p) => existsSync(p) && statSync(p).isFile();
const read = (p) => readFileSync(p, 'latin1');
const resolve = (name, angled, from) => {
  const here = from && !from.startsWith('<') ? dirname(from) : join(GAME, 'assets');
  if (!angled && isFile(join(here, name))) return { path: join(here, name), text: read(join(here, name)) };
  const s = builtin(name);
  if (s) return s;
  throw new Error(`missing header ${name} (from ${from})`);
};

/** Run `tool` with `args` (paths relative to anarch-re, as make runs it); its stdout, as bytes. */
function runTool(tool, args) {
  const file = join(GAME, 'assets', `${tool}.c`);
  const prog = compileProgram([{ file, source: read(file) }], { resolve, memory: 256 << 20, extraBuiltins: envBuiltins(ENV) });
  if (prog.failures?.length) throw new Error(`${tool}: ${prog.failures.length} functions not emitted`);
  const files = {};
  for (const a of args) if (isFile(join(GAME, a))) files[a] = new Uint8Array(readFileSync(join(GAME, a)));
  buildEnv(prog.M, ENV, { stdio: { files, exactPaths: true } });
  const r = prog.run([`assets/${tool}`, ...args]);
  if (r.code !== 0) throw new Error(`${tool} exited ${r.code}: ${String(r.stdout).slice(-300)}`);
  return Buffer.from(r.stdout, 'latin1');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rules = assetRules(read(join(GAME, 'assets.mk')));
  mkdirSync(OUT, { recursive: true });
  for (const { target, tool, args } of rules) {
    const bytes = runTool(tool, args);
    if (RED && target === rules[0].target) bytes[bytes.length >> 1] ^= 1;
    writeFileSync(join(OUT, target), bytes);
    console.log(`${target}: ${bytes.length} bytes (${tool}, ${args.length} arguments)`);
  }
  if (CHECK) {
    const { sh, put } = await import('./oracle.mjs');
    let bad = 0;
    for (const { target, tool, args } of rules) {
      const dir = '/work/anarch-assets';
      sh(`rm -rf ${dir} && mkdir -p ${dir}/assets`);
      put(`anarch-assets/assets/${tool}.c`, read(join(GAME, 'assets', `${tool}.c`)));
      put(`anarch-assets/assets/qoi_decoder.h`, read(join(GAME, 'assets', 'qoi_decoder.h')));
      for (const a of args) if (isFile(join(GAME, a))) put(`anarch-assets/${a}`, readFileSync(join(GAME, a)));
      const q = args.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
      const built = sh(`cd ${dir} && gcc -O0 -o assets/${tool} assets/${tool}.c -lm && ./assets/${tool} ${q} > out`);
      if (built.code !== 0) throw new Error(`gcc's ${tool}: ${built.stderr.slice(-300)}`);
      const gcc = sh(`base64 -w0 ${dir}/out`).stdout.trim();
      const same = Buffer.from(gcc, 'base64').equals(readFileSync(join(OUT, target)));
      if (!same) bad++;
      console.log(`${same ? 'same' : 'DIFFERS'}  ${target} vs gcc`);
    }
    console.log(bad ? `anarch-assets: ${bad} of ${rules.length} outputs differ from gcc's` : `anarch-assets: all ${rules.length} outputs are gcc's, byte for byte`);
    process.exitCode = RED ? (bad === 1 ? 0 : 1) : bad ? 1 : 0;
    if (RED) console.log(bad === 1 ? 'anarch-assets --red: the changed byte is seen (red, as it must be)' : 'anarch-assets --red: the changed byte was NOT seen');
  }
}
