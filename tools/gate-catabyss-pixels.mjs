// gate-catabyss-pixels.mjs — Catacomb Abyss's pictures, held to the REAL CATABYSS.EXE running under DOSBox-X.
//
// THE REFERENCE is the shareware 1.13's own binary on its own data; PRISM's build is the source gamesrc-ver-recreation
// took back to that version. The comparison is tools/cat-pixels.mjs, the claim and the blind spot gate-cat3d-pixels':
// every screen PRISM holds for three frames on the same key path is a screen the binary showed, and motion is not seen.
//
// The path: into the first level, where day turns to night in five skies of three seconds, then Escape's options and out
// of them, once the night has come in both runs: before it, the options would be over whichever sky the key caught. Later
// comes lightning, at random. F2's sound menu is left out: DOSBox-X has an AdLib card to list and the target has none.
//
// It SKIPS without the data set (PRISM_CATABYSS_DATA, default ~/games/catabyss). No game data enters the repository.
//
//   node tools/gate-catabyss-pixels.mjs --capture     # the real binary, into goldens/catabyss-pixels.json
//   node tools/gate-catabyss-pixels.mjs [--dump=dir]  # PRISM against it; --dump writes the screens it held
import { catPixels } from './cat-pixels.mjs';

await catPixels({
  gate: 'catabyss-pixels', name: 'catabyss', title: 'Catacomb Abyss', version: 'shareware 1.13', exe: 'CATABYSS.EXE',
  args: ['^(a@&r`'],                                       // what its menu passes: without it the game says to type START
  env: 'PRISM_CATABYSS_DATA', marker: 'EGAGRAPH.ABS', files: /\.ABS$/i,
  needs: 'the *.ABS files', where: 'the shareware 1.13 (catabs13.zip)',
  dbxKeys: '-w 20 -p 2.5 esc esc esc esc', captureSeconds: 34,
  prismKeys: [[20000, 1], [20150, 129], [22000, 1], [22150, 129]],
  seconds: 24, minScreens: 10,
});
