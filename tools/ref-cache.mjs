// ref-cache.mjs — a native reference's output, kept while nothing it was made from has changed.
//
// The references the gates compare against -- Cube built natively and drawn by Mesa, the GL demos on
// Mesa -- run in the i386 oracle container, under emulation: Cube's 300 frames take some 35 s, and a
// gate may ask for several runs. Their output depends only on what goes in -- the native binary, the
// data, the configuration, the input script, the options -- so it is kept in .oracle/ref-cache/
// under the hash of all of that, and given back instead of running again. PRISM_REF_CACHE=0 runs
// every reference.
//
// A caller names its inputs as parts of the key: strings, and Buffers or Uint8Arrays (a binary, a
// file) -- hashed, never trusted by name or date. The container itself is part of every key, as the
// list of the packages installed in it: another Mesa or another gcc is another reference.
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, readdirSync, rmSync, statSync, chmodSync } from 'node:fs';
import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sh, SCRATCH } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const DIR = join(ROOT, '.oracle', 'ref-cache');
let container = null;
/** What is installed in the oracle container, hashed: once a process. */
function containerId() {
  if (container) return container;
  const r = sh('md5sum /var/lib/dpkg/status');
  if (r.code !== 0) throw new Error(`ref-cache: cannot read the container's package list: ${r.stderr || r.stdout}`);
  container = r.stdout.trim().split(/\s+/)[0];
  return container;
}

/** The hash of every file under `dir`, names and contents, in name order -- version-control metadata left out. */
export function treeHash(dir) {
  const h = createHash('sha256');
  const walk = (d, pre) => {
    for (const f of readdirSync(d).sort()) {
      if (f === '.git' || f === '.svn') continue;
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p, `${pre}${f}/`);
      else { h.update(`${pre}${f}\0`); h.update(readFileSync(p)); }
    }
  };
  walk(dir, '');
  return h.digest('hex');
}

/**
 * `produce()`'s value for these key parts: from the cache when it holds them, else produced and kept.
 * The value must be JSON-able; Uint8Arrays inside it are kept as base64 and given back as Uint8Arrays.
 */
export async function refCached(parts, produce) {
  const h = createHash('sha256');
  h.update(containerId());
  for (const p of parts) { h.update(typeof p === 'string' ? p : Buffer.from(p.buffer ?? p, p.byteOffset ?? 0, p.byteLength ?? p.length)); h.update('\0'); }
  const file = join(DIR, `${h.digest('hex')}.json`);
  const revive = (_k, v) => (v && v.__u8 ? new Uint8Array(Buffer.from(v.__u8, 'base64')) : v);
  if (process.env.PRISM_REF_CACHE !== '0' && existsSync(file)) {
    try { return { ...JSON.parse(readFileSync(file, 'utf8'), revive), cached: true }; } catch { /* unreadable: produce again */ }
  }
  const value = await produce();
  // A reference that failed to be made ({ error }, the gates' convention) is not kept: kept, it would be the answer
  // until one of `parts` changed, though the fault was in the tooling (a path, a container), not in them.
  if (value && typeof value === 'object' && 'error' in value) return { ...value, cached: false };
  mkdirSync(DIR, { recursive: true });
  const tmp = `${file}.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(value, (_k, v) => (v instanceof Uint8Array ? { __u8: Buffer.from(v).toString('base64') } : v)));
  renameSync(tmp, file);
  return { ...value, cached: false };
}

/** The files under `dir`, as reference() takes them: { path: bytes }, each path under `prefix`. */
export function filesOf(dir, prefix = '') {
  const out = {};
  for (const f of readdirSync(dir).sort()) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) Object.assign(out, filesOf(p, `${prefix}${f}/`)); else out[prefix + f] = readFileSync(p);
  }
  return out;
}

const bytesOf = (v) => (typeof v === 'string' ? Buffer.from(v) : v);
/** The key of a command run on these files, in this container. */
function runKey(files, cmd, outputs) {
  const h = createHash('sha256').update('reference 1\0').update(containerId());
  for (const name of Object.keys(files).sort()) { const b = bytesOf(files[name]); h.update(`\0${name}\0${b.length}\0`); h.update(b); }
  return h.update(`\0${cmd}\0${outputs.join('\0')}`).digest('hex');
}
const keptFile = (key) => join(DIR, 'runs', key.slice(0, 2), key.slice(2));
function kept(key) {
  if (process.env.PRISM_REF_CACHE === '0') return null;
  try { return JSON.parse(inflateRawSync(readFileSync(keptFile(key))).toString()); } catch { return null; /* not there, or unreadable */ }
}
function keep(key, value) {
  const file = keptFile(key), tmp = `${file}.${process.pid}`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(tmp, deflateRawSync(JSON.stringify(value), { level: 1 }));
  renameSync(tmp, file);
}
let runs = 0;
/*
 * A run's directory, removed. A command may leave a directory it cannot be emptied from (EACCES): one of its own made
 * read-only, which is made writable again; or, on a Linux host (CI's runner), one the container made as root, which
 * only the container can remove.
 */
const writable = (d) => { chmodSync(d, 0o755); for (const e of readdirSync(d, { withFileTypes: true })) if (e.isDirectory()) writable(join(d, e.name)); };
function drop(dir, inside) {
  try { rmSync(dir, { recursive: true, force: true }); return; } catch (e) { if (e.code !== 'EACCES' && e.code !== 'EPERM') throw e; }
  try { writable(dir); rmSync(dir, { recursive: true, force: true }); return; } catch { /* root's */ }
  const r = sh(`rm -rf ${inside}`);
  if (r.code !== 0) throw new Error(`reference: cannot remove ${dir}: ${r.stderr}`);
}
function freshDir(fill) {
  const name = `ref-runs/${process.pid}-${runs++}`, dir = join(SCRATCH, name);
  drop(dir, `/work/${name}`);
  mkdirSync(dir, { recursive: true });
  fill(dir);
  return { dir, inside: `/work/${name}` };
}
const put = (dir, files) => { mkdirSync(dir, { recursive: true }); for (const [name, v] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), bytesOf(v)); } };

/**
 * A native reference: `cmd` run by the container's sh in a fresh directory holding `files` ({ path: string or
 * bytes }) and nothing else, and the files named in `outputs` read back -- once, then from .oracle/ref-cache/ until
 * a file, the command or the container's packages change. The directory being fresh is what makes that safe: an
 * input a gate forgets to name is a reference that does not build, never an old answer given for a new question.
 * A run that fails throws, and is not kept.
 */
export function reference(files, cmd, { outputs = [], timeout = 900000 } = {}) {
  const key = runKey(files, cmd, outputs);
  let v = kept(key);
  if (!v) {
    const { dir, inside } = freshDir((d) => put(d, files));
    try {
      const r = sh(`cd ${inside} && { ${cmd}\n}`, { timeout });
      if (r.code !== 0) throw new Error(`reference: exit ${r.code}: ${(r.stderr || r.stdout).slice(-1500)}`);
      v = { stdout: r.stdout, stderr: r.stderr, files: Object.fromEntries(outputs.map((o) => [o, readFileSync(join(dir, o)).toString('base64')])) };
    } finally { drop(dir, inside); }
    keep(key, v);
  }
  return { stdout: v.stdout, stderr: v.stderr, files: Object.fromEntries(Object.entries(v.files).map(([k, b]) => [k, Buffer.from(b, 'base64')])) };
}

/**
 * Many small references, [{ files, cmd }] -> [{ rc, out }] (its exit status and standard output): each kept by
 * itself, so that a case added to a gate runs alone. Those not kept run in one container call, four at a time, each
 * in a fresh directory of its own, its output a pipe (a file can be seeked in, and a program can tell). A case that fails is an answer (gcc refused it, main returned 3), kept as one.
 */
export function referenceCases(cases, { timeout = 900000 } = {}) {
  const keys = cases.map((c) => runKey(c.files, c.cmd, [])), got = keys.map(kept);
  const todo = got.flatMap((v, i) => (v ? [] : [i]));
  if (todo.length) {
    const { dir, inside } = freshDir((d) => { for (const i of todo) { put(join(d, `${i}`), cases[i].files); writeFileSync(join(d, `${i}.sh`), `${cases[i].cmd}\n`); } });
    try {
      const r = sh(`cd ${inside} && ls | grep '[.]sh$' | sed 's/[.]sh$//' | xargs -P 4 -I@ sh -c 'cd @ && { sh ../@.sh; echo $? > ../@.rc; } | cat > ../@.out'`, { timeout });
      for (const i of todo) {
        const rc = join(dir, `${i}.rc`);
        if (!existsSync(rc)) throw new Error(`reference: case ${i} did not end: ${(r.stderr || r.stdout).slice(-800)}`);
        keep(keys[i], got[i] = { rc: +readFileSync(rc, 'utf8'), out: readFileSync(join(dir, `${i}.out`), 'utf8') });
      }
    } finally { drop(dir, inside); }
  }
  return got;
}
