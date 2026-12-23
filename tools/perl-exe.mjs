// perl-exe.mjs — .oracle/perl/perl.hle, targets/perl.json built by the PRISM of this tree; built again when either changed.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { prismHash } from '../src/build-cache.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const perlExe = () => {
  const exe = join(ROOT, '.oracle/perl/perl.hle'), stampFile = `${exe}.prism`, json = join(ROOT, 'targets/perl.json');
  const target = createHash('sha256').update(readFileSync(json)).update(prismHash()).digest('hex');
  if (!existsSync(exe) || !existsSync(stampFile) || readFileSync(stampFile, 'utf8') !== target) {
    const r = spawnSync(process.execPath, ['--stack-size=7000', join(ROOT, 'tools/hle.mjs'), 'build', json, '-o', exe], { encoding: 'utf8' });
    if (r.status !== 0) { console.log(`FAIL Perl does not build: ${r.stderr.slice(-600)}`); process.exit(1); }
    writeFileSync(stampFile, target);
  }
  return exe;
};
