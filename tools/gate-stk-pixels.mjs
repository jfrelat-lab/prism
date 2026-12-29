// gate-stk-pixels.mjs — SuperTuxKart 0.6.2a races on PRISM as it races built natively, picture for picture.
//
// The two sides are tools/stkdiff.mjs's: STK, Bullet, ENet and PLIB built by g++ 12 over the real SDL 1.2 and Mesa in
// the oracle container (its frames cached by ref-cache), and the same sources on PRISM over sdl12.js's virtual clock.
// Frames 30, 60 and 100 of the lighthouse race (the countdown: track, four karts, "Ready!") must agree, all but a
// few edge pixels: rasterisation differs where two triangles meet, by one pixel, so 0.2 % of the picture may be off
// by more than 8 levels (measured: 13 to 20 pixels, 0.03 %).
//
// CONTROLS, red: the same comparison must fail on PRISM's frame 100 with red and blue swapped (a colour-path bug)
// and on PRISM's frame 100 against the native frame 30 (the comparison sees the picture move). The miscompile this
// gate was written after drew the sky and "Ready!" with no track: 276a3f9 (a stepped pointer over an incomplete
// struct): before it, 99.51 % of every frame was off.
//
//   node --stack-size=7000 tools/gate-stk-pixels.mjs
import { nativeFrames, prismFrames } from './stkdiff.mjs';
import { comparePictures } from './cubediff.mjs';

const AT = [30, 60, 100], TOL = 8, SHARE = 0.002;
let bad = 0;
const report = (ok, what, detail) => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(62)} ${detail}`); };
const share = (c) => c.off / c.total;
const pct = (c) => `${c.off} of ${c.total} off (${(100 * share(c)).toFixed(2)} %), worst ${c.max}`;

const nat = await nativeFrames(100, AT);
const mine = await prismFrames(100, AT);
if (mine.error) report(false, 'PRISM runs 100 frames', mine.error);
for (const k of AT) {
  if (!nat.pictures[k] || !mine.pictures[k]) { report(false, `frame ${k}`, `missing on ${nat.pictures[k] ? 'PRISM' : 'native'}'s side`); continue; }
  const c = comparePictures(mine.pictures[k], nat.pictures[k], TOL);
  report(share(c) <= SHARE, `frame ${k} as native`, pct(c));
}
const p = mine.pictures[100];
if (p && nat.pictures[100] && nat.pictures[30]) {
  const swapped = { ...p, rgb: p.rgb.slice() };
  for (let i = 0; i < swapped.rgb.length; i += 3) [swapped.rgb[i], swapped.rgb[i + 2]] = [p.rgb[i + 2], p.rgb[i]];
  const c1 = comparePictures(swapped, nat.pictures[100], TOL), c2 = comparePictures(p, nat.pictures[30], TOL);
  report(share(c1) > SHARE, 'control: red and blue swapped is refused', pct(c1));
  report(share(c2) > SHARE, 'control: frame 100 against native frame 30 is refused', pct(c2));
}
console.log(bad ? `gate-stk-pixels: ${bad} BAD` : `gate-stk-pixels: SuperTuxKart races on PRISM as its native build does, frames ${AT.join(', ')}.`);
process.exit(bad ? 1 : 0);
