// perl-static.mjs — a Perl program with the XS modules it uses, as one executable: what `perl Makefile.PL
// LINKTYPE=static` and Perl's own perlmain.c do for a build that loads no library, as a page cannot.
//
//   node tools/perl-static.mjs <name>           from targets/perl-static/<name>.json, write what differs:
//                                               corpus/<name>-generated (C), targets/<name>.json, corpus/<name>-tree
//   node tools/perl-static.mjs <name> --check   exit 1 if anything differs
//
// A module's .xs becomes C by perl-5.40.1's own xsubpp, run by that Perl as PRISM compiles it: xsubpp also reads the
// typemap of the perl that runs it, and another version's writes other code. Its boot function is registered in perlmain.c beside Perl's own extensions. The target is Perl's (targets/perl.json) with those units.
// The tree is what Perl loads at run time: perl -I<perl's lib> -Icorpus/<name>-tree/lib corpus/<name>-tree/bin/<name>
import { writeFileSync, copyFileSync, readFileSync, existsSync, mkdirSync, readdirSync, symlinkSync, statSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, relative, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { perlExe } from './perl-exe.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url))), CORPUS = join(ROOT, 'corpus'), PERL = 'perl-5.40.1';
const name = process.argv[2], recipeFile = join(ROOT, `targets/perl-static/${name}.json`);
if (!name || !existsSync(recipeFile)) { console.error('usage: node tools/perl-static.mjs <name> [--check]   (targets/perl-static/<name>.json)'); process.exit(1); }
const R = JSON.parse(readFileSync(recipeFile, 'utf8')), GEN = `${name}-generated`, TREE = `${name}-tree`;
for (const d of [PERL, 'perl-generated', ...R.lib, ...R.modules.map((m) => m.xs), ...(R.libraries ?? []).map((l) => l.dir)]) if (!existsSync(join(CORPUS, d))) { console.error(`no corpus/${d}: ${R.fetch}`); process.exit(1); }
const walk = (dir) => readdirSync(join(CORPUS, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(`${dir}/${e.name}`) : [`${dir}/${e.name}`])).sort();

// ---- Perl, as tools/gate-perl.mjs builds it
const WORK = join(ROOT, '.oracle/perl'), HLE = join(ROOT, 'tools/hle.mjs'), PARSEXS = join(CORPUS, PERL, 'dist/ExtUtils-ParseXS/lib');
const tree = existsSync(WORK) && readdirSync(WORK).find((d) => d.startsWith('tree-'));
if (!tree) { console.error('no Perl library tree in .oracle/perl: node tools/gate-perl.mjs makes it'); process.exit(1); }
const EXE = perlExe();
const perl = (cwd, args) => new Promise((ok, no) => {
  const p = spawn(process.execPath, ['--stack-size=7000', HLE, 'run', EXE, `-I${join(WORK, tree, 'usr/src/perl/lib')}`, ...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = [], err = [];
  p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => err.push(d));
  p.on('close', (code) => (code === 0 ? ok(Buffer.concat(out).toString()) : no(new Error(`perl ${args.at(-1)}: exit ${code}: ${Buffer.concat(err).toString().slice(-800)}`))));
});

// ---- each .xs: a module's own, or every one under its directory, named by its path there
const modules = R.modules.flatMap((m) => (statSync(join(CORPUS, m.xs)).isDirectory()
  ? walk(m.xs).filter((f) => f.endsWith('.xs')).map((xs) => ({ ...m, xs, out: xs.slice(m.xs.length + 1, -3).replaceAll('/', '_') }))
  : [{ out: basename(m.xs, '.xs'), ...m }]));
const text = {};
for (const m of modules) {
  const dir = join(CORPUS, dirname(m.xs));
  for (const [to, from] of Object.entries(m.copy ?? {})) if (!existsSync(join(dir, to))) copyFileSync(join(dir, from), join(dir, to));
}
// What the xsubpp script does with its arguments, for every module in one run of Perl
const XSUBPP = 'while (@ARGV) { my ($dir, $xs, $out, $maps) = splice @ARGV, 0, 4; chdir $dir or die "$dir: $!"; my $p = ExtUtils::ParseXS->new;'
  + ' $p->process_file(filename => $xs, output => $out, prototypes => 0, typemap => [split /:/, $maps]); exit 1 if $p->report_error_count }';
const scratch = mkdtempSync(join(tmpdir(), 'perl-static-'));
await perl(ROOT, [`-I${PARSEXS}`, '-MExtUtils::ParseXS', '-e', XSUBPP, '--', ...modules.flatMap((m, i) => [join(CORPUS, dirname(m.xs)), basename(m.xs), join(scratch, `${i}.c`),
  [`${PERL}/lib/ExtUtils/typemap`, ...(m.typemap ? [m.typemap] : [])].map((t) => join(CORPUS, t)).join(':')])]);
modules.forEach((m, i) => {
  // xsubpp names the file it was told to write, on its #line directives
  const c = readFileSync(join(scratch, `${i}.c`), 'utf8').replaceAll(`"${join(scratch, `${i}.c`)}"`, `"${basename(m.xs, '.xs')}.c"`), to = `corpus/${GEN}/${m.out}.c`;
  if (text[to]) throw new Error(`two modules are ${m.out}.c: name one with "out"`);
  text[to] = c;
  const boot = new Set([...c.matchAll(/^XS_EXTERNAL\(boot_(\w+)\)/gm)].map((x) => x[1]));
  if (boot.size !== 1) throw new Error(`${m.xs}: ${boot.size} boot functions`);
  [m.boot] = boot;
});
rmSync(scratch, { recursive: true });

// ---- perlmain.c with their boot functions
const main = readFileSync(join(CORPUS, 'perl-generated/perlmain.c'), 'utf8');
const boots = modules.map((m) => m.boot);
// Loaded under another name: SDL.xs is installed as SDL_perl, whose own boot function calls boot_SDL with no argument
const loadedAs = (b) => R.loadedAs?.[b] ?? b.replaceAll('__', '::');
const declared = main.replace(/^EXTERN_C void boot_DynaLoader .*$/m, (l) => [l, ...boots.map((b) => `EXTERN_C void boot_${b} (pTHX_ CV* cv);`)].join('\n'));
const registered = declared.replace(/^ *newXS\("DynaLoader::boot_DynaLoader".*$/m, (l) => [l, ...boots.map((b) => `    newXS("${loadedAs(b)}::bootstrap", boot_${b}, file);`)].join('\n'));
if (declared === main || registered === declared) throw new Error('perlmain.c is not laid out as expected');
text[`corpus/${GEN}/perlmain.c`] = registered;

// ---- the target: Perl's, its perlmain.c replaced
const base = JSON.parse(readFileSync(join(ROOT, 'targets/perl.json'), 'utf8'));
const unitDefines = { ...base.unitDefines, [`${GEN}/perlmain.c`]: { PERL_CORE: '1' } };
delete unitDefines['perl-generated/perlmain.c'];
for (const m of modules) unitDefines[`${GEN}/${m.out}.c`.toLowerCase()] = { VERSION: `"${m.version}"`, XS_VERSION: `"${m.version}"`, ...m.defines };
// A library the modules call, compiled in: { dir, units, include, defines }, its paths under its directory
const libs = (R.libraries ?? []).map((l) => ({ ...l, units: l.units.map((u) => `${l.dir}/${u}`), include: (l.include ?? []).map((i) => posix.join(l.dir, i)) }));
for (const l of libs) for (const u of l.units) if (l.defines) unitDefines[u.toLowerCase()] = l.defines;
text[`targets/${name}.json`] = `${JSON.stringify({
  name,
  title: R.title,
  dir: 'corpus',
  fetch: R.fetch,
  _build: `Written by tools/perl-static.mjs from targets/perl-static/${name}.json.`,
  units: { list: [...base.units.list.filter((u) => u !== 'perl-generated/perlmain.c'), `${GEN}/perlmain.c`, ...modules.map((m) => `${GEN}/${m.out}.c`), ...libs.flatMap((l) => l.units)] },
  include: [...base.include, ...R.include, ...libs.flatMap((l) => l.include)],
  defines: base.defines,
  unitDefines,
  env: [...base.env.filter((n) => n !== 'stdio' || !R.env.includes('kernel')), ...R.env],
  host: R.host ?? base.host,
  compile: base.compile,
}, null, 1)}\n`;

// ---- the directory Perl loads from
for (const lib of R.lib) for (const f of walk(lib).filter((x) => x.endsWith('.pm'))) text[`corpus/${TREE}/lib/${relative(lib, f)}`] = readFileSync(join(CORPUS, f), 'latin1');
for (const [to, from] of Object.entries(R.files)) text[`corpus/${TREE}/${to}`] = readFileSync(join(CORPUS, from), 'latin1');
// The subs after __END__ of a module that loads them as they are called, one file each, as `make` splits them
for (const pm of R.autosplit ?? []) {
  const dir = mkdtempSync(join(tmpdir(), 'autosplit-'));
  await perl(dir, ['-MAutoSplit', '-e', 'autosplit($ARGV[0], $ARGV[1], 0, 0, 0)', join(CORPUS, pm), dir]);
  const below = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? below(join(d, e.name)) : [join(d, e.name)]));
  for (const f of below(dir)) text[`corpus/${TREE}/lib/auto/${relative(dir, f)}`] = readFileSync(f, 'latin1').replaceAll(ROOT, '.');
  rmSync(dir, { recursive: true });
}
// What Module::Build writes of a build's choices: none to report, no library being found by its path.
for (const pkg of R.configData ?? []) text[`corpus/${TREE}/lib/${pkg.replaceAll('::', '/')}/ConfigData.pm`] = `package ${pkg}::ConfigData;\nsub config { return undef }\nsub feature { return 1 }\n1;\n`;

const enc = (f) => (f.startsWith(`corpus/${TREE}`) ? 'latin1' : 'utf8');
const off = Object.keys(text).filter((f) => !existsSync(join(ROOT, f)) || readFileSync(join(ROOT, f), enc(f)) !== text[f]);
if (process.argv.includes('--check')) {
  console.log(off.length ? `differ: ${off.slice(0, 20).join(' ')}` : `${modules.length} modules and ${Object.keys(text).length} files are what the build writes`);
  process.exit(off.length ? 1 : 0);
}
for (const f of off) { mkdirSync(dirname(join(ROOT, f)), { recursive: true }); writeFileSync(join(ROOT, f), text[f], enc(f)); }
// A distribution's data, where File::ShareDir finds it: dist_dir('<dist>')
for (const [dist, from] of Object.entries(R.share ?? {})) {
  const at = join(CORPUS, TREE, 'lib/auto/share/dist', dist);
  mkdirSync(dirname(at), { recursive: true });
  if (!existsSync(at)) symlinkSync(join(CORPUS, from), at);
}
console.log(`${modules.length} modules; ${off.length} files written`);
