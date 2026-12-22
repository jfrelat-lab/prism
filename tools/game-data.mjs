// game-data.mjs — where a gate finds game data the repository does not ship.
//
// One table, because each gate reading its own environment variable meant a gate SKIPPED on a machine
// that had the data, for want of a variable nobody had set that day. The rule is the same for all: the
// variable when it is set, else the usual place under the home directory, and only a directory that
// holds the file the gate reads. A variable set to a place without it is an error and not a skip: the
// user asked for that data, and running on other data, or not at all, would hide it. Set to nothing
// (PRISM_QUAKE_DATA= node ...) it means "without the data".
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const DATA = {
  quake: { env: 'PRISM_QUAKE_DATA', home: 'games/quake', holds: 'id1/pak0.pak', what: "Quake's data" },
  quake3: { env: 'PRISM_QUAKE3_DATA', home: 'games/quake3', holds: 'baseq3/pak0.pk3', what: "Quake III's data" },
  sdlpop: { env: 'PRISM_SDLPOP_DATA', home: 'games/sdlpop', holds: 'data', what: "SDLPoP's data" },
  mame: { env: 'PRISM_MAME_ROMS', home: 'games/mame', holds: 'invaders.zip', what: "MAME's ROM sets (0.37b5)" },
};

/** Does `dir` hold `path`, letter case aside in every component, as the DOS releases spell them? */
function holds(dir, path) {
  let at = dir;
  for (const part of path.split('/')) {
    if (!existsSync(at)) return false;
    const found = readdirSync(at).find((f) => f.toLowerCase() === part);
    if (!found) return false;
    at = join(at, found);
  }
  return true;
}

/** The directory of a game's data, or null when this machine does not have it. */
export function gameData(name, { env = process.env, home = homedir() } = {}) {
  const d = DATA[name], asked = env[d.env];
  if (asked !== undefined) {
    if (!asked) return null;
    if (!holds(asked, d.holds)) throw new Error(`${d.env}=${asked}: no ${d.holds} there`);
    return asked;
  }
  const usual = join(home, d.home);
  return holds(usual, d.holds) ? usual : null;
}

/** What to tell gate-skip.mjs: [what is missing, how to supply it]. */
export function dataMissing(name) {
  const d = DATA[name];
  return [`${d.what}: a directory containing ${d.holds}`, `put it at ~/${d.home}, or set ${d.env}`];
}
