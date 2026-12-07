// gate-pp-cache.mjs — the header token cache a build shares between its units (src/cpp/cpp.js).
//
// Units preprocessed with one shared cache must give the token streams they give each with none,
// header tokens must really be shared (else the cache does nothing), and a header whose text
// changed under the same path must be lexed again. Controls: a cache entry whose tokens are stale
// is caught, and a build with no cache shares nothing.
//
//   node tools/gate-pp-cache.mjs
import { Preprocessor } from '../src/cpp/cpp.js';

const HEADERS = {
  '/inc/common.h': '#ifndef COMMON_H\n#define COMMON_H\nint shared_name(int);\n#define TWICE(x) ((x) * SCALE)\n#endif\n',
};
const resolverOver = (files) => (name) => (files[`/inc/${name}`] !== undefined ? { path: `/inc/${name}`, text: files[`/inc/${name}`] } : null);

const UNITS = [
  { file: '/src/a.c', text: '#define SCALE 2\n#include "common.h"\nint a = TWICE(3);\n' },
  { file: '/src/b.c', text: '#define SCALE 5\n#include "common.h"\nint b = TWICE(4);\n' },
];
const spell = (ts) => ts.map((t) => t.v).join(' ').trim();
const run = (unit, files, tokenCache) => new Preprocessor({ resolve: resolverOver(files), tokenCache }).run(unit.text, unit.file);

let bad = 0;
const check = (ok, text, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}${!ok && detail ? `\n     ${detail}` : ''}`); if (!ok) bad++; };

// 1. The same streams with and without the cache, each unit's own macros applied to the header's tokens.
const cache = new Map();
const alone = UNITS.map((u) => run(u, HEADERS, null));
const shared = UNITS.map((u) => run(u, HEADERS, cache));
check(UNITS.every((_, i) => spell(alone[i]) === spell(shared[i])), 'two units over one cache give the token streams they give alone',
  shared.map(spell).join(' | '));
check(spell(shared[1]).includes('( ( 4 ) * 5 )'), "the second unit's macros still apply to the cached header", spell(shared[1]));

// 2. The header's tokens are the SAME objects in both units: the cache is used.
const first = (ts) => ts.find((t) => t.v === 'shared_name');
check(first(shared[0]) === first(shared[1]), "the header's tokens are shared between the units");
check(first(alone[0]) !== first(alone[1]), 'control: with no cache nothing is shared');

// 3. A header changed under the same path is lexed again.
const edited = { '/inc/common.h': HEADERS['/inc/common.h'].replace('shared_name', 'renamed_name') };
const after = spell(run(UNITS[0], edited, cache));
check(after.includes('renamed_name') && !after.includes('shared_name'), 'a header whose text changed is lexed again', after);

// Control: an entry claiming the new text but holding the old tokens is what the check above must catch.
const old = new Map();
run(UNITS[0], HEADERS, old);
const stale = new Map([...old].map(([k, v]) => [k, { ...v, source: edited[k] }]));
const wrong = spell(run(UNITS[0], edited, stale));
check(wrong.includes('shared_name'), 'control: a stale entry would give the old tokens, and the check sees it', wrong);

console.log(bad ? `\n${bad} FAILED` : '\nthe header token cache changes nothing but how often a header is lexed');
process.exit(bad ? 1 : 0);
