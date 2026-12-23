// erf.js -- erf and erfc by fdlibm's rational approximations (s_erf.c, Sun Microsystems 1993, freely redistributable
// with this notice), the ones glibc and musl use, over Math.exp:
// within a few units in the last place (measured against macOS's: 2 for erf, 5 for erfc).
const EFX = 1.28379167095512586316e-01, ERX = 8.45062911510467529297e-01;
const PP = [1.28379167095512558561e-01, -3.25042107247001499370e-01, -2.84817495755985104766e-02, -5.77027029648944159157e-03, -2.37630166566501626084e-05];
const QQ = [1, 3.97917223959155352819e-01, 6.50222499887672944485e-02, 5.08130628187576562776e-03, 1.32494738004321644526e-04, -3.96022827877536812320e-06];
const PA = [-2.36211856075265944077e-03, 4.14856118683748331666e-01, -3.72207876035701323847e-01, 3.18346619901161753674e-01, -1.10894694282396677476e-01, 3.54783043256182359371e-02, -2.16637559486879084300e-03];
const QA = [1, 1.06420880400844228286e-01, 5.40397917702171048937e-01, 7.18286544141962662868e-02, 1.26171219808761642112e-01, 1.36370839120290507362e-02, 1.19844998467991074170e-02];
const RA = [-9.86494403484714822705e-03, -6.93858572707181764372e-01, -1.05586262253232909814e+01, -6.23753324503260060396e+01, -1.62396669462573470355e+02, -1.84605092906711035994e+02, -8.12874355063065934246e+01, -9.81432934416914548592e+00];
const SA = [1, 1.96512716674392571292e+01, 1.37657754143519042600e+02, 4.34565877475229228821e+02, 6.45387271733267880336e+02, 4.29008140027567833386e+02, 1.08635005541779435134e+02, 6.57024977031928170135e+00, -6.04244152148580987438e-02];
const RB = [-9.86494292470009928597e-03, -7.99283237680523006574e-01, -1.77579549177547519889e+01, -1.60636384855821916062e+02, -6.37566443368389627722e+02, -1.02509513161107724954e+03, -4.83519191608651397019e+02];
const SB = [1, 3.03380607434824582924e+01, 3.25792512996573918826e+02, 1.53672958608443695994e+03, 3.19985821950859553908e+03, 2.55305040643316442583e+03, 4.74528541206955367215e+02, -2.24409524465858183362e+01];
const poly = (c, x) => { let r = 0; for (let i = c.length - 1; i >= 0; i--) r = r * x + c[i]; return r; };
const word = new DataView(new ArrayBuffer(8));

/** erfc(a) for a >= 1.25, without the subtraction that would cost its digits. */
function tail(a) {
  const s = 1 / (a * a), big = a >= 1 / 0.35;
  const r = poly(big ? RB : RA, s) / poly(big ? SB : SA, s);
  word.setFloat64(0, a); word.setUint32(4, 0);
  const z = word.getFloat64(0);                                  // a's upper half, whose square is exact
  return Math.exp(-z * z - 0.5625) * Math.exp((z - a) * (z + a) + r) / a;
}

export function erf(x) {
  const a = Math.abs(x);
  if (a !== a) return x;
  if (a < 0.84375) {
    if (a < 2 ** -28) return a < 2 ** -1000 ? 0.125 * (8 * x + 8 * EFX * x) : x + EFX * x;
    const z = x * x;
    return x + x * (poly(PP, z) / poly(QQ, z));
  }
  const y = a < 1.25 ? ERX + poly(PA, a - 1) / poly(QA, a - 1) : a >= 6 ? 1 : 1 - tail(a);
  return x < 0 ? -y : y;
}

export function erfc(x) {
  const a = Math.abs(x);
  if (a !== a) return x;
  if (a < 0.84375) {
    if (a < 2 ** -56) return 1 - x;
    const z = x * x, y = poly(PP, z) / poly(QQ, z);
    return x < 0.25 ? 1 - (x + x * y) : 0.5 - (x - 0.5 + x * y);
  }
  if (a < 1.25) { const y = poly(PA, a - 1) / poly(QA, a - 1); return x < 0 ? 1 + (ERX + y) : 1 - ERX - y; }
  if (a >= 28 || x < -6) return x < 0 ? 2 : 0;
  return x < 0 ? 2 - tail(a) : tail(a);
}
