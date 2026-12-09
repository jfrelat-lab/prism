// gate-curl.mjs — src/env/curl.c answers as libcurl does on a host where no name resolves.
//
// tests/curl/probe.c drives the easy interface the way FreeCiv 2.6's utility/netfile.c does --
// a handle reused through curl_easy_reset, header lists walked and freed, a MIME post, the error
// buffer, CURLINFO_RESPONSE_CODE -- and prints every answer. gcc builds it against the real libcurl
// (7.88.1, Debian 12) in the oracle; PRISM builds it with src/env/curl.c. Its hosts are under
// .invalid, which never resolves, so the real library gives the no-network answer whatever network
// the oracle container has. The two outputs must be byte for byte the same.
//
// And it has to be able to fail: with curl.c reporting CURLE_COULDNT_CONNECT, as a host that resolved
// but could not connect would, the outputs must differ.
//
//   node tools/gate-curl.mjs
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileProgram, builtinHeaderResolver } from '../src/compile.js';
import { sh, SCRATCH } from './oracle.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const PROBE = join(ROOT, 'tests/curl/probe.c');
const CURL_C = join(ROOT, 'src/env/curl.c');

const work = join(SCRATCH, 'gate-curl');
mkdirSync(work, { recursive: true });
writeFileSync(join(work, 'probe.c'), readFileSync(PROBE));
const built = sh('cd gate-curl && gcc -o probe probe.c -lcurl && ./probe', { timeout: 120000 });
if (built.code !== 0) { console.error(built.stdout, built.stderr); process.exit(1); }
const gcc = built.stdout;

function prism(curlSource) {
  const std = builtinHeaderResolver();
  const prog = compileProgram([
    { file: PROBE, source: readFileSync(PROBE, 'latin1') },
    { file: CURL_C, source: curlSource },
  ], { resolve: (name) => std(name) });
  return prog.run().stdout;
}

let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) failed++; };

const mine = prism(readFileSync(CURL_C, 'latin1'));
check(mine === gcc, 'curl.c prints what libcurl 7.88.1 prints');
if (mine !== gcc) {
  const a = mine.split('\n'), b = gcc.split('\n');
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) console.log(`    line ${i + 1}\n      prism: ${a[i]}\n      gcc  : ${b[i]}`);
}
const mutated = readFileSync(CURL_C, 'latin1').replace('return CURLE_COULDNT_RESOLVE_HOST;', 'return CURLE_COULDNT_CONNECT;');
check(mutated !== readFileSync(CURL_C, 'latin1') && prism(mutated) !== gcc, 'control: a connect failure instead of a resolve failure does not agree');

console.log(failed ? `${failed} check(s) failed` : 'libcurl on a host with no network answers as src/env/curl.c does');
process.exit(failed ? 1 : 0);
