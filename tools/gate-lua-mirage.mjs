// gate-lua-mirage.mjs — the part of Lua's suite that needs a shell: main.lua, and files.lua past its popen.
//
// tools/gate-lua.mjs runs the suite alone, where nothing answers `sh -c`. Here Lua is a process of
// MIRAGE-LINUX in an OASIS image of Debian (tools/mirage-image.mjs): io.popen and os.execute reach a real
// dash, which starts Lua again, and signals, exit codes and redirections go through a kernel. The image is
// made here for the test and published nowhere.
//
// THE REFERENCE is the same Lua built by i386 gcc and run in the oracle container on the same files. Both
// must end with the same status and print the same lines, up to the names of temporary files.
//
// The two files stop on i386 Linux too, natively: files.lua:811 wants a time_t past 2^31, and main.lua:380
// wants readline's echo. files.lua's end is covered by gate-lua's `_port` run; main.lua is run again
// without that one assertion. libs/lib2-v2.so, which gcc would have to build, is a Lua module instead.
//
// main.lua's last block is Ctrl-C: a script that loops without a system call, interrupted by kill -INT, needs
// signals on both sides (tools/gate-signals.mjs here, MIRAGE from its 8e8238c).
//
// Red controls: a kernel.js whose pclose does not wait for the shell's status must fail files.lua, and a
// signals.js that never tells the kernel of a handler main.lua's Ctrl-C.
//
//   node tools/gate-lua-mirage.mjs
import { readFileSync, writeFileSync, readdirSync, statSync, rmSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh, SCRATCH } from './oracle.mjs';
import { hubImage, mirageCopy } from './mirage-image.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LUA = join(ROOT, 'corpus/lua');
if (!existsSync(join(LUA, 'testes'))) skip(`corpus missing: ${LUA}`, 'git clone --depth 1 -b v5.4.7 https://github.com/lua/lua.git corpus/lua');
const debian = hubImage('linux/debian-bookworm');

// ---- the files both sides run
const main = readFileSync(join(LUA, 'testes', 'main.lua'), 'utf8');
const ECHO = 'assert(string.find(t, [[\n1 --\n2a = 2\n3\n]], 1, true))\n', CTRL_C = "print('testing Ctrl C')\ndo\n";
if (main.split(ECHO).length !== 2 || main.split(CTRL_C).length !== 2) { console.log('FAIL main.lua is not the one this gate was written for'); process.exit(1); }
const RUNS = {
  'files.lua': { stops: 'files.lua:811' },
  'main.lua': { stops: 'main.lua:380' },
  'main-rest.lua': { stops: null, needs: 'OK', source: main.replace(ECHO, '\n'.repeat(5)) },
};
const added = { 'lib2-v2.lua': 'return { id = function () return true end }\n' };
for (const [f, { source }] of Object.entries(RUNS)) if (source) added[f] = source;

/** What a run says, without what may differ: temporary files' names, process numbers, how many kills it took. */
const plain = (s) => s.replace(/\/tmp\/lua_\w+/g, '/tmp/lua_X').replace(/pid \d+/g, 'pid N').replace(/with \d+ kills/g, 'with N kills').trimEnd();

// ---- one tree for both sides: in the container's /work, and a layer of the image
const TREE = join(SCRATCH, 'lua-mirage-tree');
rmSync(TREE, { recursive: true, force: true });
mkdirSync(join(TREE, 'usr/src/lua'), { recursive: true });
for (const f of readdirSync(LUA)) if (/\.[ch]$/.test(f)) cpSync(join(LUA, f), join(TREE, 'usr/src/lua', f));
cpSync(join(LUA, 'testes'), join(TREE, 'root/testes'), { recursive: true });
for (const [f, text] of Object.entries(added)) writeFileSync(join(TREE, 'root/testes', f), text);

// ---- i386 Linux. stdin is a pipe (files.lua wants a seek on it to fail), the user an ordinary one.
const native = {};
try {
  const units = JSON.parse(readFileSync(join(ROOT, 'targets/lua.json'), 'utf8')).units.list.join(' ');
  const r = sh(`set -e; rm -rf /tmp/lua-gate; mkdir /tmp/lua-gate; cp -r /work/lua-mirage-tree/usr/src/lua /work/lua-mirage-tree/root/testes /tmp/lua-gate; cd /tmp/lua-gate/lua
    printf '%s\\n' ${units} | xargs -P 6 -n 1 gcc -w -O1 -DLUA_USE_POSIX -c; gcc -o /usr/bin/lua *.o -lm; chown -R nobody /tmp/lua-gate; cd ../testes; set +e
    for f in ${Object.keys(RUNS).join(' ')}; do : | setpriv --reuid=65534 --clear-groups lua $f > /tmp/lua-gate/o 2>&1; s=$?; echo "@@$f $s"; cat /tmp/lua-gate/o; done
    rm -rf /tmp/lua-gate /usr/bin/lua`);
  if (!r.stdout.includes('@@')) throw new Error(`native build: ${r.stderr.slice(-400)}`);
  for (const part of r.stdout.split(/^@@/m).slice(1)) { const [, f, s, text] = /^(\S+) (\d+)\n([^]*)$/.exec(part); native[f] = { status: Number(s), text: plain(text) }; }
} catch (e) { if (e?.code === 'PRISM_MISSING') skip(e.message); throw e; }

// ---- PRISM's, in the image
function machine(name, prism) {
  const m = mirageCopy(name, { prism });
  m.stamp();
  const file = m.image('lua', { ...debian, title: 'PRISM gate: Lua',
    layers: [...debian.layers, { dir: TREE }, { prism: 'vendor/prism/targets/lua.json', src: '/usr/src/lua', to: '/usr/bin/lua' }],
    entry: { run: '/bin/sh', cwd: '/root/testes', env: { TERM: 'dumb' } } });
  return async (f) => {
    const r = await m.run(file, `: | lua ${f} 2>&1; echo "@@$?"`);
    const at = /^([^]*)@@(\d+)\s*$/.exec(r.out);
    return at ? { status: Number(at[2]), text: plain(at[1]) } : { status: null, text: `${r.code === null ? 'time limit' : `oasis exit ${r.code}`}: ${(r.err || r.out).slice(-300)}` };
  };
}
const differs = (f, got) => {
  const a = native[f].text.split('\n'), b = got.text.split('\n'), i = a.findIndex((l, k) => l !== b[k]);
  if (i >= 0 || a.length !== b.length) return `line ${(i < 0 ? a.length : i) + 1}: native ${JSON.stringify(a[i] ?? '(end)')}, PRISM ${JSON.stringify(b[i < 0 ? a.length : i] ?? '(end)')}`;
  return got.status === native[f].status ? null : `status: native ${native[f].status}, PRISM ${got.status}`;
};

let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `  ${detail}` : ''}`); };
for (const [f, { stops, needs }] of Object.entries(RUNS)) {
  const n = native[f], there = stops ? n.status === 1 && n.text.includes(`${stops}:`) : n.status === 0 && n.text.endsWith(needs);
  if (!there) report(false, `${f} natively ${stops ? `stops at ${stops}` : 'ends'}`, `status ${n.status}: ${n.text.slice(-200)}`);
}

// ---- the controls' PRISM: this one with one line changed
const mutated = (name, file, from, to) => {
  const dir = join(SCRATCH, name);
  rmSync(dir, { recursive: true, force: true });
  for (const d of ['src', 'tools', 'targets', 'package.json']) cpSync(join(ROOT, d), join(dir, d), { recursive: true });
  const path = join(dir, file), was = readFileSync(path, 'utf8');
  if (was.split(from).length !== 2) report(false, `control ${name}: could not place the mutation (the source changed?)`);
  writeFileSync(path, was.replace(from, to));
  return dir;
};
const MUTANT = mutated('lua-mirage-mutant', 'src/env/kernel.js', "      if (status < 0) { setErrno(-status); return -1; }\n      return status;\n    },\n  });", "      return 0;\n    },\n  });");
const DEAF = mutated('lua-mirage-deaf', 'src/env/signals.js', 'a.fn > 1 ? CAUGHT : a.fn', '0');

// The first run of a machine compiles Lua into the layer cache; the others find it there.
const here = machine('mirage-lua', ROOT), mutant = machine('mirage-lua-mutant', MUTANT), deaf = machine('mirage-lua-deaf', DEAF);
const [first, red, mute] = await Promise.all([here('files.lua'), mutant('files.lua'), deaf('main-rest.lua')]);
const got = { 'files.lua': first };
await Promise.all(Object.keys(RUNS).filter((f) => !got[f]).map(async (f) => { got[f] = await here(f); }));
for (const [f, { stops }] of Object.entries(RUNS)) {
  const d = differs(f, got[f]);
  report(!d, `${f} on MIRAGE-LINUX, as on i386 Linux: ${stops ? `stops at ${stops}` : 'to its end'} (${native[f].text.split('\n').length} lines)`, d ?? '');
}
const d = differs('files.lua', red);
report(!!d && red.status !== null, 'control: pclose not waiting for the shell\'s status', d ? d.slice(0, 200) : 'NOT SEEN');
const c = differs('main-rest.lua', mute);
report(!!c && /testing Ctrl C/.test(mute.text), 'control: a handler the kernel is not told of, in the Ctrl-C block', c ? c.slice(0, 200) : 'NOT SEEN');
for (const d of [MUTANT, DEAF]) rmSync(d, { recursive: true, force: true });

console.log(bad ? `\ngate-lua-mirage: ${bad} FAILED` : "\ngate-lua-mirage: Lua's shell tests do in an OASIS image what they do on i386 Linux, Ctrl-C included.");
process.exit(bad ? 1 : 0);
