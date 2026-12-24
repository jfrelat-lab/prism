// gate-bstone-pixels.mjs — Blake Stone's pictures, held to the REAL BS_AOG.EXE running under DOSBox-X.
//
// THE REFERENCE is the shareware 3.0's own binary on its own data; PRISM's build is the source gamesrc-ver-recreation
// took back to that version. The comparison is tools/cat-pixels.mjs: every screen PRISM holds for three 70 Hz frames is a
// screen the binary showed.
//
// The path is no key at all: the opening screens, the credits, then the first demo. As in gate-wolf3d-pixels a demo sees
// motion too: it draws the same frames however fast the machine, and one wrong decision changes every frame after it.
//
// It SKIPS without the data set (PRISM_BSTONE_DATA, default ~/games/bstone). No game data enters the repository.
//
//   node tools/gate-bstone-pixels.mjs --capture     # the real binary, into goldens/bstone-pixels.json
//   node tools/gate-bstone-pixels.mjs [--dump=dir]  # PRISM against it; --dump writes the screens it held
import { catPixels } from './cat-pixels.mjs';

await catPixels({
  gate: 'bstone-pixels', name: 'bstone', title: 'Blake Stone', version: 'shareware 3.0', exe: 'BS_AOG.EXE',
  env: 'PRISM_BSTONE_DATA', marker: 'VSWAP.BS1', files: /\.BS1$/i,
  needs: 'the *.BS1 files', where: 'the shareware 3.0 (1bs30.zip, then BSSW30.SHR, a zip)',
  dbxKeys: null, captureSeconds: 100, prismKeys: [],
  set: ['sblaster oplmode=none', 'gus gus=false'],      // the machine PRISM's env is: no sound card
  seconds: 80, minScreens: 200, demoAfter: 34, minDemo: 150,
});
