// gate-d3d9-store.mjs — where src/env/d3d9-com.js keeps a resource's bytes, and what it hands the device model.
//
//   node tools/gate-d3d9-store.mjs
//
// The three terms MIRAGE-WIN32 set for sharing the layer (its Atrium and .kkrieger lock textures every frame):
//   - ONE COPY: a level's bytes are the program's memory that LockRect handed out, made once; a second lock
//     returns the same memory, what was written still in it;
//   - at UnlockRect only the locked rectangle goes to the model (textureWrite with that rect, its bytes from
//     the rect's origin, the level's pitch apart), and at a buffer's Unlock only the locked range (bufferWrite)
//     -- but for a managed buffer's first, which sends it whole (Wine's test_max_index16 writes past its lock);
//   - a lock with D3DLOCK_READONLY sends nothing at its unlock.
// The device model is recordD3D9() (headless), wrapped to keep every call; the guest the scattered one
// (src/runtime/guest.js), pages of 16 bytes, so a copy that assumes flat memory shows.
// Also: a texture level that GetRenderTarget hands out and the program releases leaves its texture's count as it was;
// a device Release (after GetDevice) leaves a bound texture alone; the texture's last Release while bound does not
// destroy it, its unbinding then does.
// RED CONTROLS, each a mutated copy of d3d9-com.js: the whole level pushed at an unlock, READONLY ignored, the
// whole buffer pushed, the store made again at each lock, a bound object destroyed at its last Release, any object with a `tex`
// counted as a texture level.
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MODULE = join(ROOT, 'src/env/d3d9-com.js');
const { makeScatteredGuest } = await import(pathToFileURL(join(ROOT, 'src/runtime/guest.js')).href);

function machine() {
  const buf = new ArrayBuffer(1 << 20), u8 = new Uint8Array(buf);
  let top = 0x1000;
  const M = { u8, dv: new DataView(buf), mod: { u8, dv: new DataView(buf), intern: () => 0 }, rt: { malloc: (n) => { const p = top; top += (n + 15) & ~15; return p; }, calloc: (n, s) => M.rt.malloc(n * s), free() {} } };
  M.mod.mem = M.mod; M.buffer = buf;
  return M;
}

async function run(modUrl) {
  const { d3d9Com, recordD3D9 } = await import(modUrl);
  const M = machine(), G = makeScatteredGuest(M, { page: 16 });
  const rec = recordD3D9(), log = [];
  const model = { ...rec, createDevice(p) {
    const d = rec.createDevice(p);
    return new Proxy(d, { get: (t, k) => (typeof t[k] === 'function' ? (...a) => { log.push([k, a]); return t[k](...a); } : t[k]) });
  } };
  let allocs = 0;
  const com = d3d9Com(G, { model: () => model, method: () => 0, alloc: (n) => { allocs++; return G.malloc(n); } });
  const call = (p, name, ...a) => com.impl(com.object(p).iface, name)(p, ...a);
  const out = G.malloc(64), r = G.malloc(16), pp = G.malloc(64);
  const got = {};

  const d3d = com.create9(32);
  G.fill(pp, 64, 0); G.set32(pp, 640); G.set32(pp + 4, 480); G.set32(pp + 24, 1); G.set32(pp + 32, 1);      // 640x480, DISCARD, windowed
  call(d3d, 'CreateDevice', 0, 1, 0, 0x40, pp, out);
  const dev = G.get32(out);
  call(dev, 'CreateTexture', 64, 64, 1, 0, 21, 1, out, 0);
  const tex = G.get32(out);

  // a rectangle of level 0, written and unlocked
  const writes = () => log.filter(([k]) => k === 'textureWrite');
  G.copyOut(r, new Uint8Array(Int32Array.of(8, 4, 24, 12).buffer));
  const before = allocs;
  call(tex, 'LockRect', 0, out, r, 0);
  const pitch = G.get32(out), at = G.get32(out + 4);
  for (let y = 0; y < 8; y++) G.copyOut(at + y * pitch, Uint8Array.from({ length: 64 }, (_, i) => (y * 64 + i) & 255));
  call(tex, 'UnlockRect', 0);
  const w = writes();
  got.rect = w.length === 1 ? JSON.stringify(w[0][1][2]) : `${w.length} writes`;
  got.rectBytes = w.length === 1 ? w[0][1][3].length === 7 * pitch + 64 && w[0][1][3][pitch + 1] === 65 && w[0][1][4] === pitch : false;

  // the whole level, READONLY: the same memory, what was written in it, nothing sent
  call(tex, 'LockRect', 0, out, 0, 0x10);
  const base = G.get32(out + 4);
  got.oneCopy = base === at - 4 * pitch - 32 && G.get8(base + 4 * pitch + 32 + pitch + 1) === 65 && allocs - before === 1;
  call(tex, 'UnlockRect', 0);
  got.readonlySilent = writes().length === 1;

  // a buffer's range
  call(dev, 'CreateVertexBuffer', 1024, 0, 0x102, 1, out, 0);
  const vb = G.get32(out);
  for (let i = 0; i < 2; i++) {
    call(vb, 'Lock', 100, 40, out, 0);
    G.copyOut(G.get32(out), new Uint8Array(40).fill(7));
    call(vb, 'Unlock');
  }
  const bw = log.filter(([k]) => k === 'bufferWrite');
  got.range = bw.map(([, a]) => `${a[1]}+${a[2].length}`).join(' ');

  // a device reference taken and dropped (GetDevice, then Release) leaves the texture bound to a stage alone:
  // a device's `tex` is its bound textures, not a level's texture; releasing the texture itself does reach the model
  const releases = () => log.filter(([k]) => k === 'release').length;
  // a render-target texture's level set as the render target, handed out by GetRenderTarget and released: the
  // texture's count is back
  call(dev, 'CreateTexture', 64, 64, 1, 1, 21, 0, out, 0);
  const rtTex = G.get32(out);
  call(rtTex, 'GetSurfaceLevel', 0, out);
  const level = G.get32(out);
  call(dev, 'SetRenderTarget', 0, level);
  call(dev, 'GetRenderTarget', 0, out); call(G.get32(out), 'Release');
  got.levelCount = releases() === 0 && call(rtTex, 'AddRef') === 3 && call(rtTex, 'Release') === 2;   // the texture's and the level's
  call(level, 'Release');
  call(dev, 'SetTexture', 0, tex); call(dev, 'SetTexture', 1, tex);
  try {
    call(tex, 'GetDevice', out); call(G.get32(out), 'Release');
    got.boundKept = releases() === 0 && call(tex, 'AddRef') === 2 && call(tex, 'Release') === 1;   // its count untouched too
  } catch { got.boundKept = false; }
  call(dev, 'SetTexture', 1, 0);
  // ... and its last Release while bound leaves it to the device (Direct3D 9's own reference), until it is unbound
  if (com.object(tex)) call(tex, 'Release');            // freed already, when the device's Release took it
  got.boundAlive = releases() === 0;
  call(dev, 'SetTexture', 0, 0);
  got.texFreed = releases() === 1;
  // StretchRect between two formats converts: R5G6B5 red, green, blue and grey to X8R8G8B8 (a 5- or 6-bit channel
  // widened by repeating its top bits), and back to R5G6B5 as it was
  const plain = (fmt) => { call(dev, 'CreateOffscreenPlainSurface', 4, 1, fmt, 0, out, 0); return G.get32(out); };
  const lock = (sf) => { call(sf, 'LockRect', r, 0, 0); return G.get32(r + 4); };
  const s565 = plain(23), s888 = plain(22), back = plain(23);
  G.copyOut(lock(s565), new Uint8Array(Uint16Array.of(0xf800, 0x07e0, 0x001f, 0x8410).buffer)); call(s565, 'UnlockRect');
  call(dev, 'StretchRect', s565, 0, s888, 0, 0);
  const p888 = lock(s888); got.convert = [0, 1, 2, 3].map((i) => (G.get32(p888 + 4 * i) >>> 0).toString(16)).join(' '); call(s888, 'UnlockRect');
  call(dev, 'StretchRect', s888, 0, back, 0, 0);
  const pb = lock(back); got.convertBack = [0, 1, 2, 3].map((i) => (G.get8(pb + 2 * i) | (G.get8(pb + 2 * i + 1) << 8)).toString(16)).join(' '); call(back, 'UnlockRect');
  return got;
}

const WANT = { rect: '{"left":8,"top":4,"right":24,"bottom":12}', rectBytes: true, oneCopy: true, readonlySilent: true, range: '0+1024 100+40', levelCount: true, boundKept: true, boundAlive: true, texFreed: true,
  convert: 'ffff0000 ff00ff00 ff0000ff ff848284', convertBack: 'f800 7e0 1f 8410' };
const wrong = (got) => Object.keys(WANT).filter((k) => got[k] !== WANT[k]).map((k) => `${k} ${got[k]}`);
let bad = 0;
const report = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };

const w0 = wrong(await run(pathToFileURL(MODULE).href));
report(w0.length === 0, `one copy, the locked rect and range only, nothing after a READONLY lock; a device Release keeps its bound texture, which outlives its last Release until unbound; StretchRect converts R5G6B5 <-> X8R8G8B8${w0.length ? ' -- ' + w0.join(', ') : ''}`);

const CONTROLS = [
  ['R5G6B5 written with red and blue swapped', 'put16(b, i, ((p[0] >> 3) << 11) | ((p[1] >> 2) << 5) | (p[2] >> 3))', 'put16(b, i, ((p[2] >> 3) << 11) | ((p[1] >> 2) << 5) | (p[0] >> 3))'],
  ['a 5-bit channel widened by a shift alone', 'const x5 = (v) => (v << 3) | (v >> 2)', 'const x5 = (v) => (v << 3)'],
  ['the whole level pushed at an unlock', 'push(rec, lk.r && clip(rec, lk.r));', 'push(rec, null);'],
  ['READONLY ignored', 'if (lk.flags & LOCK_READONLY) return S_OK;\n    const t = rec.tex,', 'const t = rec.tex,'],
  ['a managed buffer never sent whole', 'if (lk && b.pool === 1 && !b.sent', 'if (false && b.pool === 1 && !b.sent'],
  ['the whole buffer pushed', 'b.dev.bufferWrite(b.h, lk.off, G.copyIn(b.mem + lk.off, lk.n))', 'b.dev.bufferWrite(b.h, 0, G.copyIn(b.mem, b.length))'],
  ['the store made again at each lock', '    if (rec.mem) return rec.mem;\n', ''],
  ['a handed-out texture level not counted on its texture', 'if (texLevel(ob)) return unknown.AddRef(ob.tex);', 'if (texLevel(ob)) return ++ob.ref;'],
  ['a bound object destroyed at its last Release', 'if (ob.bound > 0) ob.dead = true; else destroy(self);', 'destroy(self);'],
  ['any object with a `tex` counted as a texture level', "const texLevel = (ob) => (ob.base === 'IDirect3DSurface9' || ob.base === 'IDirect3DVolume9') && !!ob.tex;", 'const texLevel = (ob) => !!ob.tex;'],
];
const dir = mkdtempSync(join(tmpdir(), 'd3d9store-'));
// the mutated copy lives elsewhere: its sibling imports are made absolute
const text = readFileSync(MODULE, 'utf8').replace(/from '\.\/([\w-]+\.js)'/g, (_, f) => `from '${pathToFileURL(join(ROOT, 'src/env', f)).href}'`);
for (const [i, [what, from, to]] of CONTROLS.entries()) {
  if (text.split(from).length !== 2) { report(false, `control "${what}": its text is not in the module once`); continue; }
  const f = join(dir, `${i}.mjs`);
  writeFileSync(f, text.replace(from, () => to));
  // a mutated layer may free an object the scenario still uses: that stop is the control turning red too
  const w = await run(pathToFileURL(f).href).then(wrong, (e) => [`stopped: ${e.message}`]);
  report(w.length > 0, `control: ${what} -- ${w.join(', ') || 'nothing seen'}`);
}
rmSync(dir, { recursive: true, force: true });
console.log(bad ? `\n${bad} WRONG` : '\nThe bytes are kept once, and the model is handed what was locked for writing, no more; the controls turn red.');
process.exit(bad ? 1 : 0);
