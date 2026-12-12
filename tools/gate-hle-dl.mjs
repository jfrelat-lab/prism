// gate-hle-dl.mjs — a PRISM executable that dlopens one of its own modules finds it when run as a process
// (src/hle.js), as it does under tools/run.mjs: the soname -> module table travels in the header, and the
// module reaches the environment's functions as the main program does.
//
//   node --stack-size=7000 tools/gate-hle-dl.mjs
//
// THE CLAIM, on a target made here: main.c dlopens "/opt/lib/libhi.so" (a full path, as Quake II's vid_so.c
// builds one) and calls its `hi`; the module `hi` (soname libhi.so) returns 7 plus what XF86DGAQueryVersion
// answers (0: the X server has no XFree86-DGA, as Quake II 3.21's rw_x11.c asks). Run as a process, it prints
// "hi 7" and exits 0; the header's envOptions.dl.modules is { "libhi.so": "hi" }.
// RED CONTROLS, mutated in place and undone: runProcess ignores the header's table (src/hle.js);
// XF86DGAQueryVersion missing from BUILTINS (src/compile.js), which leaves a module's call to it unbound.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const HLE = join(ROOT, 'src', 'hle.js');

const MAIN = `#include <stdio.h>
#include <dlfcn.h>
int main(void) {
  void *h = dlopen("/opt/lib/libhi.so", RTLD_NOW);
  if (!h) { printf("dlopen: %s\\n", dlerror()); return 1; }
  int (*hi)(void) = (int (*)(void))dlsym(h, "hi");
  if (!hi) { printf("dlsym: %s\\n", dlerror()); return 2; }
  printf("hi %d\\n", hi());
  return 0;
}
`;
const HI = `#include <X11/Xlib.h>
#include <X11/extensions/xf86dga.h>
int hi(void) { int major = 0, minor = 0; return 7 + XF86DGAQueryVersion(0, &major, &minor); }
`;

function run() {
  const dir = mkdtempSync(join(tmpdir(), 'gate-hle-dl-'));
  try {
    writeFileSync(join(dir, 'main.c'), MAIN);
    writeFileSync(join(dir, 'hi.c'), HI);
    const exe = join(dir, 't.hle');
    const build = `const { buildHleTarget } = await import(${JSON.stringify(pathToFileURL(join(ROOT, 'tools', 'hle.mjs')).href)});
      const { readHle } = await import(${JSON.stringify(pathToFileURL(HLE).href)});
      const bytes = await buildHleTarget({ name: 't', dir: ${JSON.stringify(dir)}, units: { list: ['main.c'] }, env: ['stdio', 'dl', 'x11'],
        modules: { hi: { units: ['hi.c'], soname: 'libhi.so', exports: ['hi'] } } });
      (await import('node:fs')).writeFileSync(${JSON.stringify(exe)}, bytes);
      console.log(JSON.stringify(readHle(bytes).header.envOptions ?? null));`;
    const b = spawnSync(process.execPath, ['--stack-size=7000', '--input-type=module', '-e', build], { cwd: ROOT, encoding: 'utf8' });
    if (b.status !== 0) return { error: `build: ${(b.stderr || b.stdout).trim().split('\n').pop()}` };
    const r = spawnSync(process.execPath, ['--stack-size=7000', join(ROOT, 'tools', 'hle.mjs'), 'run', exe], { cwd: dir, encoding: 'utf8', timeout: 60000 });
    return { options: b.stdout.trim().split('\n').pop(), stdout: r.stdout, status: r.status };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; return ok; };
const verdict = (r) => [
  [r.options === JSON.stringify({ dl: { modules: { 'libhi.so': 'hi' } } }), `header: envOptions ${r.options}`],
  [r.stdout === 'hi 7\n' && r.status === 0, `run: ${JSON.stringify(r.stdout)} status ${r.status}`],
];

const r = run();
if (r.error) check(false, r.error);
else for (const [ok, what] of verdict(r)) check(ok, what);

const MUTATIONS = {
  'runProcess ignores the table': [HLE, 'if (env.includes(\'dl\') && envOptions?.dl) extra.dl = { ...envOptions.dl };',
    'if (false) extra.dl = { ...envOptions.dl };'],
  'XF86DGAQueryVersion missing from BUILTINS': [join(ROOT, 'src', 'compile.js'),
    '  XF86DGAQueryVersion: { ret: I, params: [P, P, P] }, ', '  '],
};
if (bad) console.log('skip controls: the unmutated run is red');
else for (const [name, [file, from, to]] of Object.entries(MUTATIONS)) {
  const src = readFileSync(file, 'utf8');
  if (!src.includes(from)) { check(false, `control ${name}: could not place the mutation (the source changed?)`); continue; }
  try {
    writeFileSync(file, src.replace(from, to));
    const m = run();
    const failed = m.error ? ['the run fails'] : verdict(m).filter(([ok]) => !ok).map(([, w]) => w.split(':')[0]);
    check(failed.length > 0, `control: ${name} -- ${failed.length ? `red: ${failed.join('; ')}` : 'went UNNOTICED'}`);
  } finally { writeFileSync(file, src); }
}
console.log(bad ? `${bad} FAILED` : 'all green');
process.exit(bad ? 1 : 0);
