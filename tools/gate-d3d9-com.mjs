// gate-d3d9-com.mjs — src/env/d3d9-com.js's vtables against the method orders of <d3d9.h>.
//
// A COM call is a slot index: `dev->lpVtbl->Clear` reads whatever pointer sits at Clear's position in the
// table, whatever its name. d3d9-com.js builds each table from VTABLES' string, in its order, and both hosts
// read the arguments by its signatures: PRISM passes them as the program's call made them, but MIRAGE-WIN32's
// stubs decode the stack by the signature's count (and pop that many words: stdcall), and take a `f` from a
// float register on x64. The orders and the parameters are d3d9.h's, kept once in src/env/headers-d3d9.js;
// this gate holds every Direct3D 9 interface of VTABLES to them:
//   - the methods, by name, in the header's order, as many as it has;
//   - each method's argument count, `this` left out;
//   - a `f` exactly where the header has a float.
// It also lists the methods d3d9-com.js leaves to answer E_NOTIMPL; D3DX's, which has some, shows the list can fill.
//
// The gate first runs on mutated copies of VTABLES -- two methods swapped, one missing, an argument count
// off by one, a float declared as a word -- and each must come out red, so a gate that cannot fail does not
// pass.
//
//   node tools/gate-d3d9-com.mjs [--verbose]
import { d3d9Methods, d3d9ParamTypes, D3D9_INTERFACES } from '../src/env/headers-d3d9.js';
import { VTABLES, d3d9Com } from '../src/env/d3d9-com.js';

const VERBOSE = process.argv.includes('--verbose');

const parse = (s) => s.trim().split(/\s+/).map((t) => t.split(':'));
const argsOf = (sig) => (/^\d+$/.test(sig) ? 'u'.repeat(+sig) : sig);

/** Every check `tables` passes or fails: [{ ok, what, detail }]. */
function check(tables) {
  const out = [];
  const t = (ok, what, detail = '') => out.push({ ok, what, detail });
  for (const [iface, s] of Object.entries(tables)) {
    if (!D3D9_INTERFACES.includes(iface)) continue;
    const ms = parse(s), names = d3d9Methods(iface), types = d3d9ParamTypes(iface);
    const wrong = [];
    for (let k = 0; k < Math.max(ms.length, names.length); k++) {
      const [n, sig] = ms[k] ?? ['(none)', ''];
      if (n !== names[k]) { wrong.push(`slot ${k}: ${n} where ${names[k] ?? '(no method)'} is`); continue; }
      const a = argsOf(sig), want = types[k];
      if (a.length !== want.length) wrong.push(`${n}: ${a.length} arguments, d3d9.h has ${want.length} (${want.join(', ')})`);
      else want.forEach((ty, i) => { if ((ty === 'float') !== (a[i] === 'f')) wrong.push(`${n}: argument ${i + 1} is ${ty}, the signature says ${a[i]}`); });
    }
    t(wrong.length === 0, `${iface}: ${ms.length} methods in d3d9.h's order of ${names.length}, their arguments as it declares them`,
      wrong.slice(0, 6).join('\n        ') + (wrong.length > 6 ? `\n        ... ${wrong.length} in all` : ''));
  }
  const seen = new Set(Object.keys(tables).filter((i) => D3D9_INTERFACES.includes(i)));
  for (const i of ['IDirect3D9', 'IDirect3DDevice9', 'IDirect3DTexture9', 'IDirect3DCubeTexture9', 'IDirect3DVolumeTexture9', 'IDirect3DSurface9',
    'IDirect3DVertexBuffer9', 'IDirect3DIndexBuffer9', 'IDirect3DSwapChain9', 'IDirect3DVertexShader9', 'IDirect3DPixelShader9', 'IDirect3DVertexDeclaration9', 'IDirect3DQuery9'])
    if (!seen.has(i)) t(false, `${i} has a table`, 'not in VTABLES');
  return out;
}

// Which methods are left to answer E_NOTIMPL: every table made on a guest that records nothing.
function unwritten() {
  const missing = [];
  const G = new Proxy({}, { get: () => () => 0 });
  const com = d3d9Com(G, { model: () => ({}), method: () => 0, alloc: () => 0 });
  for (const [iface, s] of Object.entries(VTABLES))
    for (const [n] of parse(s)) {
      let r; try { r = com.impl(iface, n)(); } catch { continue; }
      if (r === 0x80004001 && com.impl(iface, n).length === 0) missing.push(`${iface}::${n}`);
    }
  return missing;
}

// ---------------------------------------------------------------- mutations: each must be red
const edit = (iface, f) => ({ ...VTABLES, [iface]: f(VTABLES[iface]) });
const MUTANTS = [
  ['Clear and BeginScene swapped', edit('IDirect3DDevice9', (s) => s.replace('BeginScene:0', 'XX').replace('Clear:upuufu', 'BeginScene:0').replace('XX', 'Clear:upuufu'))],
  ['the texture\'s AddDirtyRect missing', edit('IDirect3DTexture9', (s) => s.replace(' AddDirtyRect:1', ''))],
  ['DrawIndexedPrimitive with 5 arguments', edit('IDirect3DDevice9', (s) => s.replace('DrawIndexedPrimitive:6', 'DrawIndexedPrimitive:5'))],
  ['Clear\'s Z a word', edit('IDirect3DDevice9', (s) => s.replace('Clear:upuufu', 'Clear:upuuuu'))],
  ['the cube\'s LockRect with the texture\'s arguments', edit('IDirect3DCubeTexture9', (s) => s.replace('LockRect:5', 'LockRect:4'))],
  ['no volume texture table', (() => { const v = { ...VTABLES }; delete v.IDirect3DVolumeTexture9; return v; })()],
];

let bad = 0;
for (const [what, tables] of MUTANTS) {
  const red = check(tables).some((c) => !c.ok);
  console.log(`${red ? 'red ' : 'GREEN'} control: ${what}`);
  if (!red) bad++;
}
for (const c of check(VTABLES)) {
  if (!c.ok || VERBOSE) console.log(`${c.ok ? 'ok  ' : 'FAIL'} ${c.what}${c.ok || !c.detail ? '' : '\n        ' + c.detail}`);
  if (!c.ok) bad++;
}
const n = check(VTABLES).length;
const all = unwritten(), notImpl = all.filter((m) => D3D9_INTERFACES.includes(m.split('::')[0]));
console.log(`E_NOTIMPL: ${notImpl.length} Direct3D 9 methods${notImpl.length ? ': ' + notImpl.join(' ') : ''}; ${all.length - notImpl.length} of D3DX's and Direct3D 8's`);
if (all.length === notImpl.length) { console.log('FAIL the E_NOTIMPL probe found none anywhere: it cannot see one'); bad++; }
console.log(bad ? `${bad} failed` : `all ${n} tables in d3d9.h's order, ${MUTANTS.length} controls red`);
process.exit(bad ? 1 : 0);
