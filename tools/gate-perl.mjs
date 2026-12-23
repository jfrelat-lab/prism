// gate-perl.mjs -- Perl 5.40.1 compiled by PRISM, on Perl's own test suite (t/), against the same Perl built by gcc.
//
// THE REFERENCE is the native i386 build of tools/perl-configure.mjs, same configuration, run in the oracle container
// on the same files: which numbered tests pass there. Its answers are kept in .oracle/perl/native.json under the hash
// of its configuration. A test that passes there and not here is a loss; what fails in both is not one.
//
// WHERE PERL RUNS. Most files run it as a process on this machine (tools/hle.mjs run). The files that start another
// program (backticks, runperl, pipes) need a kernel with processes: they run in MIRAGE-LINUX, from a Debian image
// made here (tools/mirage-image.mjs) and published nowhere.
//
// tests/perl-known.json lists the files with known losses and how many, each with its cause: fewer is an improvement to record, more
// a regression. The main cause is a fork whose child goes on interpreting: fork here is vfork (src/env/kernel.js).
//
// Red controls: the runtime's source changed as it is loaded must lose tests in the file named with it.
//
//   node tools/gate-perl.mjs              a selection, about a minute once Perl is built
//   node tools/gate-perl.mjs --all        all of t/ (508 files), about 17 minutes
//   node tools/gate-perl.mjs op/pack.t    these files
import { readFileSync, writeFileSync, existsSync, mkdirSync, rmSync, readdirSync, chmodSync, symlinkSync, cpSync, mkdtempSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { sh } from './oracle.mjs';
import { hubImage, mirageCopy } from './mirage-image.mjs';
import { prismHash } from '../src/build-cache.js';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const WORK = join(ROOT, '.oracle/perl'), BUILD = '/opt/perl540/src';
const { files: KNOWN, processes } = JSON.parse(readFileSync(join(ROOT, 'tests/perl-known.json'), 'utf8'));
const PROCESSES = new Set(processes);
const args = process.argv.slice(2);

if (!existsSync(join(ROOT, 'corpus/perl-generated'))) skip('corpus missing: corpus/perl-generated', 'node tools/perl-configure.mjs');
const config = sh(`sha256sum ${BUILD}/config.sh ${BUILD}/perl | sha256sum`).stdout.slice(0, 16);
if (sh(`test -x ${BUILD}/perl`).code !== 0) skip(`no native Perl at ${BUILD} in the oracle container`, 'node tools/perl-configure.mjs');

let bad = 0;
const report = (ok, what) => { if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); };

// ---- the tree both sides run in: the native build's, without its objects
const tree = join(WORK, `tree-${config}`);
if (!existsSync(join(tree, 'done'))) {
  for (const d of readdirSync(WORK)) if (d.startsWith('tree-')) rmSync(join(WORK, d), { recursive: true, force: true });
  mkdirSync(join(tree, 'usr/src/perl'), { recursive: true });
  const r = sh(`cd ${BUILD} && tar cf /work/perl/tree.tar --exclude='*.o' --exclude='*.a' --exclude='*.c' lib t ext dist cpan Porting regen MANIFEST TestInit.pm AUTHORS config.sh Makefile $(ls regen*.pl) op.h op.c opcode.h perl.h`);
  if (r.code !== 0) throw new Error(`the native tree: ${r.stderr.slice(-300)}`);
  if (spawnSync('tar', ['xf', join(WORK, 'tree.tar'), '-C', join(tree, 'usr/src/perl')]).status !== 0) throw new Error('the native tree did not unpack');
  rmSync(join(WORK, 'tree.tar'));
  rmSync(join(tree, 'usr/src/perl/t/perl'), { force: true });
  symlinkSync('../perl', join(tree, 'usr/src/perl/t/perl'));
  writeFileSync(join(tree, 'done'), '');
}
const SRC = join(tree, 'usr/src/perl'), T = join(SRC, 't');

// ---- Perl by this PRISM
const hash = prismHash(), exe = join(WORK, 'perl.hle'), stampFile = join(WORK, 'perl.hle.prism');
const target = createHash('sha256').update(readFileSync(join(ROOT, 'targets/perl.json'))).update(hash).digest('hex');
if (!existsSync(exe) || !existsSync(stampFile) || readFileSync(stampFile, 'utf8') !== target) {
  const r = spawnSync(process.execPath, ['--stack-size=7000', join(ROOT, 'tools/hle.mjs'), 'build', join(ROOT, 'targets/perl.json'), '-o', exe], { encoding: 'utf8' });
  if (r.status !== 0) { console.log(`FAIL Perl does not build: ${r.stderr.slice(-600)}`); process.exit(1); }
  writeFileSync(stampFile, target);
}

// ---- which files
const all = ['base', 'cmd', 'comp', 'io', 're', 'op', 'op/hook', 'uni', 'mro', 'lib', 'class']
  .flatMap((d) => (existsSync(join(T, d)) ? readdirSync(join(T, d)).filter((f) => f.endsWith('.t')).sort().map((f) => `${d}/${f}`) : []));
const SELECTION = [...all.filter((f) => /^(base|cmd|mro|class)\//.test(f) && !PROCESSES.has(f)), 'op/sprintf2.t', 'op/pack.t', 'op/time.t', 'op/hash.t', 'uni/sprintf.t', 're/regexp.t', 'io/perlio.t', 'op/tr.t',
  'base/term.t', 'io/dup.t', 'io/inplace.t', 'op/exec.t', 'op/chdir.t', 'op/each.t'];
const named = args.filter((a) => a.endsWith('.t'));
const files = named.length ? named : args.includes('--all') ? all : SELECTION;

/** The numbered tests of a run that pass, TODO ones included; what it printed is TAP. */
const passed = (tap) => {
  const out = [];
  let i = 0;
  for (const m of tap.matchAll(/^(not )?ok\b ?(\d+)?(.*)/gm)) { i++; if (!m[1] || /# TODO/.test(m[3])) out.push(Number(m[2] ?? i)); }
  return [...new Set(out)];
};
const pool = async (list, width, work) => { const q = [...list]; await Promise.all(Array.from({ length: width }, async () => { while (q.length) await work(q.shift()); })); };

// ---- the native answers
const store = join(WORK, 'native.json');
let native = existsSync(store) ? JSON.parse(readFileSync(store, 'utf8')) : {};
if (native.config !== config) native = { config, files: {} };
const unknown = files.filter((f) => !native.files[f]);
if (unknown.length) {
  console.log(`native Perl on ${unknown.length} files, once...`);
  await pool(unknown, 4, (f) => new Promise((done) => {
    const p = spawn('docker', ['exec', 'prism-oracle', 'sh', '-c', `cd ${BUILD}/t && ln -sf ../perl perl; export PERL_CORE=1 LC_ALL=C; timeout 600 ./perl -I../lib ${f} 2>/dev/null </dev/null`], { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => { native.files[f] = passed(out); done(); });
  }));
  writeFileSync(store, JSON.stringify(native));
}

// ---- PRISM's
const here = join(SRC, 'perl');
function onThisMachine(f, { hook = null, seconds = 240 } = {}) {
  return new Promise((done) => {
    const p = spawn(process.execPath, [...(hook ? ['--import', pathToFileURL(hook).href] : []), '--stack-size=7000', join(ROOT, 'tools/hle.mjs'), 'run', exe, '-I../lib', f],
      { cwd: T, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, PERL_CORE: '1', LC_ALL: 'C' } });
    let out = '';
    const timer = setTimeout(() => p.kill('SIGKILL'), seconds * 1000);
    p.stdout.on('data', (d) => { out += d; });
    p.on('close', () => { clearTimeout(timer); done(passed(out)); });
  });
}
let machines = 0;
// The host's clock: MIRAGE's own counts cycles, runs through a wait at once, and ended a machine that had only waited.
process.env.MIRAGE_LXWALLCLOCK = '1';
let debian = null;
async function onMirage(f) {
  debian ??= hubImage('linux/debian-bookworm');
  const m = mirageCopy(`mirage-perl-${process.pid}-${machines++}`);
  try {
    m.stamp();
    const file = m.image('perl', { ...debian, title: 'PRISM gate: Perl', layers: [...debian.layers, { dir: tree }], entry: { run: '/bin/sh', cwd: '/usr/src/perl/t', env: { TERM: 'dumb' } } });
    const r = await m.run(file, `export HOME=/root PERL_CORE=1 LC_ALL=C; ./perl -I../lib ${f} 2>/dev/null </dev/null`, { seconds: 900 });
    return passed(r.out);
  } finally { rmSync(m.dir, { recursive: true, force: true }); }
}
cpSync(exe, here); chmodSync(here, 0o755);

const results = {};
const t0 = Date.now();
const judge = (f, got) => {
  const want = native.files[f], have = new Set(got), lost = want.filter((n) => !have.has(n)), known = KNOWN[f]?.lost ?? 0;
  results[f] = lost.length;
  if (lost.length > known) report(false, `${f}: ${lost.length} of the native build's ${want.length} tests lost, ${known} known: ${lost.slice(0, 12).join(' ')}`);
  else if (lost.length < known) console.log(`     ${f}: ${lost.length} lost, better than the ${known} of tests/perl-known.json`);
};
const elsewhere = files.filter((f) => PROCESSES.has(f)), local = files.filter((f) => !PROCESSES.has(f));
await pool(local, 5, async (f) => judge(f, await onThisMachine(f)));
await pool(elsewhere, 4, async (f) => judge(f, await onMirage(f)));
const same = files.filter((f) => results[f] === 0).length, tests = files.reduce((n, f) => n + native.files[f].length, 0), lost = files.reduce((n, f) => n + results[f], 0);
report(bad === 0, `${same} of ${files.length} files pass all the native build passes; ${tests - lost} of its ${tests} tests, ${Math.round((Date.now() - t0) / 1000)} s`);

// ---- red controls: the runtime's text changed as Node loads it, nothing written in src/
if (!named.length) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-perl-'));
  const controls = [
    ["a time_t read as unsigned", 'src/env/stdio.js', 'const secs = tp ? M.mod.dv.getInt32(tp, true) :', 'const secs = tp ? M.mod.dv.getUint32(tp, true) :', 'op/time.t'],
    ['%g past 100 digits refused', 'src/runtime/runtime.js', 'if (p < 100) {', 'if (p > 0) { return v.toExponential(p);', 'op/sprintf2.t'],
    ['fchdir that does nothing', 'src/env/kernel.js', 'fchdir: (fd) => ret(sys(SYS.fchdir, fd)),', 'fchdir: () => 0,', 'op/chdir.t'],
  ];
  await pool(controls, 3, async ([name, file, from, to, f]) => {
    const path = join(ROOT, file), text = readFileSync(path, 'utf8');
    if (text.split(from).length !== 2) return report(false, `control ${name}: the text to change is not there once`);
    const id = createHash('md5').update(name).digest('hex').slice(0, 8), loader = join(dir, `${id}-loader.mjs`), hook = join(dir, `${id}.mjs`);
    writeFileSync(loader, `export async function load(url, context, next) { const r = await next(url, context); return url === ${JSON.stringify(pathToFileURL(path).href)} ? { ...r, source: String(r.source).replace(${JSON.stringify(from)}, () => ${JSON.stringify(to)}) } : r; }\n`);
    writeFileSync(hook, `import { register } from 'node:module';\nregister(${JSON.stringify(pathToFileURL(loader).href)});\n`);
    const [plain, mutant] = await Promise.all([onThisMachine(f), onThisMachine(f, { hook })]);
    return report(mutant.length < plain.length, `control: ${name}: ${f} passes ${mutant.length} tests, ${plain.length} without it`);
  });
  rmSync(dir, { recursive: true, force: true });
}

console.log(bad ? `\ngate-perl: ${bad} WRONG` : "\ngate-perl: Perl compiled by PRISM passes what gcc's build passes, but the losses recorded, and the controls turn red.");
process.exit(bad ? 1 : 0);
