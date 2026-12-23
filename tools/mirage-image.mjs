// mirage-image.mjs — programs of THIS checkout run by MIRAGE-LINUX from an OASIS image, for gates.
//
// MIRAGE runs the PRISM it vendors (vendor/prism), and a bundle runs only on the revision that emitted it.
// So its code (src, tools' scripts) is copied into .oracle/<name>, with vendor/prism a link to this checkout
// and src/prism/revision.js stamped with this prismHash(). Nothing in MIRAGE's own tree is touched. The
// images are the hub's (jfrelat-lab/oasis-images, beside MIRAGE or $OASIS_IMAGES), read and never written.
//
// Nothing is downloaded: an image whose layers are not in OASIS's cache is a SKIP that names it.
import { readFileSync, writeFileSync, existsSync, rmSync, mkdirSync, symlinkSync, readdirSync, statSync, cpSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { SCRATCH } from './oracle.mjs';
import { skip } from './gate-skip.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIRAGE = resolve(process.env.PRISM_MIRAGE ?? join(ROOT, '..', 'mirage'));
const HUB = resolve(process.env.OASIS_IMAGES ?? join(MIRAGE, '..', 'oasis-images'));
export const LAYERS = join(process.env.OASIS_CACHE ?? join(homedir(), '.cache', 'oasis'), 'layers');

/** The hub's manifest of `image` ("linux/debian-bookworm"); a SKIP without MIRAGE, the hub or its cached layers. */
export function hubImage(image) {
  if (!existsSync(join(MIRAGE, 'src', 'prism', 'worker.js'))) skip(`no MIRAGE with PRISM executables at ${MIRAGE}`, 'set PRISM_MIRAGE to a MIRAGE checkout that has src/prism/worker.js');
  const file = join(HUB, 'oasis', 'images', `${image}.json`);
  if (!existsSync(file)) skip(`no ${image} in the OASIS hub at ${HUB}`, 'git clone https://github.com/jfrelat-lab/oasis-images beside MIRAGE, or set OASIS_IMAGES');
  const r = spawnSync(process.execPath, [join(MIRAGE, 'tools', 'oasis.mjs'), 'inspect', image], { encoding: 'utf8', env: { ...process.env, OASIS_IMAGES: HUB } });
  const layers = r.stdout.split('\n').filter((l) => /^(\S.*?)\s+\{"/.test(l) && /"(docker|deb|tar|busybox)"/.test(l));
  if (r.status !== 0 || !layers.length || layers.some((l) => !l.startsWith('cached'))) skip(`${image}'s layers are not in OASIS's cache`, `node ${join(MIRAGE, 'tools', 'oasis.mjs')} pull ${image}`);
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** A copy of MIRAGE's code in .oracle/<name> running this checkout, or `prism`, another PRISM tree (a mutant's). */
export function mirageCopy(name, { prism = ROOT } = {}) {
  const copy = join(SCRATCH, name);
  rmSync(copy, { recursive: true, force: true });
  mkdirSync(join(copy, 'vendor'), { recursive: true });
  cpSync(join(MIRAGE, 'src'), join(copy, 'src'), { recursive: true });
  cpSync(join(MIRAGE, 'package.json'), join(copy, 'package.json'));
  // tools/: its scripts only (it also holds hundreds of MB of data)
  const walk = (rel) => {
    for (const f of readdirSync(join(MIRAGE, rel))) {
      const r = join(rel, f), st = statSync(join(MIRAGE, r));
      if (st.isDirectory()) walk(r);
      else if (/\.(m?js|json)$/.test(f) && st.size < 2 << 20) { mkdirSync(join(copy, rel), { recursive: true }); cpSync(join(MIRAGE, r), join(copy, r)); }
    }
  };
  walk('tools');
  symlinkSync(prism, join(copy, 'vendor', 'prism'));
  return {
    dir: copy,
    /** The revision of src/ as it is now. prismHash() caches once per process, so a child computes it. */
    stamp() {
      const h = spawnSync(process.execPath, ['--input-type=module', '-e', `import {prismHash} from ${JSON.stringify(join(prism, 'src', 'build-cache.js'))}; console.log(prismHash())`], { encoding: 'utf8' }).stdout.trim();
      const rev = join(copy, 'src', 'prism', 'revision.js');
      writeFileSync(rev, readFileSync(rev, 'utf8').replace(/'[0-9a-f]{64}'/, `'${h}'`));
    },
    image(id, manifest) { const f = join(copy, `${id}.json`); writeFileSync(f, JSON.stringify(manifest, null, 2)); return f; },
    /** `command` by the image's /bin/sh: { out, err, code }, code null at the time limit. */
    run: (manifestFile, command, { seconds = 100 } = {}) => new Promise((done) => {
      const p = spawn(process.execPath, ['--stack-size=7000', join(copy, 'tools', 'oasis.mjs'), 'run', manifestFile, '--terminal', '-c', command],
        { detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, OASIS_IMAGES: HUB } });
      let out = '', err = '';
      p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { err += d; });
      // The MIRAGE run oasis.mjs starts would outlive it at 100 % of a core: the process group ends whole.
      const end = () => { try { process.kill(-p.pid, 'SIGKILL'); } catch { /* the group already ended */ } };
      const timer = setTimeout(end, seconds * 1000);
      p.on('close', (code) => { clearTimeout(timer); end(); done({ out, err, code }); });
    }),
  };
}
