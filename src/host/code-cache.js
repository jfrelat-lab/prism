// code-cache.js — the program's JavaScript through V8's code cache, for the Node host.
//
// A PRISM executable carries its program as JavaScript source, and `new Function` makes V8 pre-parse all
// of it at every start: 0.46 s for CPython 3.15's 42 MB, before a line of C runs. A vm.Script given the
// code cache V8 produced for the same source skips that, and the functions the last run compiled come
// back compiled too -- the cache is written when the process exits, so it holds what the run needed.
//
// The cache lives in PRISM_CODE_CACHE (a directory), or <tmpdir>/prism-code-cache; PRISM_CODE_CACHE=off
// turns it off. One file per source and V8 version. A cache V8 rejects (other flags, a corrupt file) is
// a miss: the source is compiled as usual and the file written again. The page does not use this:
// a browser keeps its own cache of the scripts it loads.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';

/** A `compileSource(src)` for runBundle: what `new Function(src)()` returns, the program's factory. */
export function nodeCodeCache({ dir = process.env.PRISM_CODE_CACHE } = {}) {
  if (dir === 'off') return null;
  const where = dir || join(tmpdir(), 'prism-code-cache');
  return (src) => {
    const key = createHash('sha256').update(process.versions.v8).update('\0').update(src).digest('hex').slice(0, 32);
    const file = join(where, `${key}.v8`);
    const cachedData = existsSync(file) ? readFileSync(file) : undefined;
    // On one line with the source's first, so a line number in a stack trace is the source's own.
    const script = new vm.Script(`(function(){${src}\n})`, { filename: 'prism-program.js', cachedData });
    if (!cachedData || script.cachedDataRejected) {
      process.once('exit', () => {
        try {
          mkdirSync(where, { recursive: true });
          const tmp = `${file}.${process.pid}.tmp`;
          writeFileSync(tmp, script.createCachedData());
          renameSync(tmp, file);
        } catch { /* a cache that cannot be written is only a slower next start */ }
      });
    }
    return script.runInThisContext()();
  };
}
