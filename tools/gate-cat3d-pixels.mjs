// gate-cat3d-pixels.mjs — Catacomb 3-D's pictures, held to the REAL CAT3D.EXE running under DOSBox-X.
//
// THE REFERENCE is the 1.00 release's own binary on its own data, driven by AUTOTYPE and recorded by DOSBox-X
// (tools/dosref.mjs, machine=vgaonly: the machine PRISM's environment is). PRISM's build is the 1.21 source on
// that same data, with the EGA tables tools/cat3d-static.mjs takes out of that binary.
//
// THE CLAIM is gate-keen-pixels': every screen PRISM shows for at least STABLE consecutive frames on the same key
// path (Space at the title, Enter for a new game, Enter for its difficulty, then nothing) is a screen the binary
// showed, pixel for pixel in the DAC's six bits. The path ends standing in the first level, so the walls and the
// scroll in front of the player are drawn by the scalers the program compiled at run time, run on MIRAGE's CPU.
//
// THE ONE EXCLUSION: the "Loading Control Panel" box, LOADING seconds after the first key. Its bar says how fast the
// machine reads its files, over whichever picture the key interrupted.
//
// WHAT IT CANNOT SEE: motion. Both runs move by elapsed tics, so no two frames of a walk are the same frame.
//
// It SKIPS without the data set (PRISM_CAT3D_DATA, default ~/games/catacomb3d). No game data enters the
// repository: the golden holds hashes of screens.
//
//   node tools/gate-cat3d-pixels.mjs --capture     # the real binary, into goldens/cat3d-pixels.json
//   node tools/gate-cat3d-pixels.mjs [--dump=dir]  # PRISM against it; --dump writes the screens it held
import { catPixels } from './cat-pixels.mjs';

await catPixels({
  gate: 'cat3d-pixels', name: 'catacomb3d', title: 'Catacomb 3-D', version: '1.00', exe: 'CAT3D.EXE',
  env: 'PRISM_CAT3D_DATA', marker: 'static', files: /\.C3D$/i,
  needs: 'EGAGRAPH.C3D and static/', where: 'the 1.00 release (tools/cat3d-static.mjs writes static/)',
  // The binary waits for a key at its text screen; the commas are for the title, the credits and the scores.
  dbxKeys: '-w 6 -p 4 space , , space enter enter', captureSeconds: 52,
  // Late enough that the title, the credits and the high scores have each stood still before the key.
  prismKeys: [[22000, 57], [22150, 185], [25000, 28], [25150, 156], [27000, 28], [27150, 156]],
  seconds: 40, minScreens: 8, loadingAfterKey: true,
});
