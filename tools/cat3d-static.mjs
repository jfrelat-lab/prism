// cat3d-static.mjs — the EGA tables a Catacomb 3-D data set was built with, taken from its own CAT3D.EXE.
//
// The source release is 1.21; every copy of the game to be found is 1.00 (docs/COMPAT.md). Its maps and sound are the
// ones 1.21 links headers for, its pictures are not: EGAGRAPH.C3D sits at other offsets, under another dictionary. The
// executable (LZEXE, tools/lzexe.mjs) has both, each beside a table that is the source tree's byte for byte: EGAhead
// after audiohead, in the next paragraph, and EGAdict after audiodict. This writes the tree's two object files again
// with those bytes. What it writes is the user's data and never belongs in this repository.
//
//   node tools/cat3d-static.mjs --data=~/Projects/catacomb3d-data/Cataco3D [--out=<data dir>/static]
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { unlzexe } from './lzexe.mjs';
import { readOmf } from '../src/asm/omf.js';

const TREE = join(dirname(dirname(fileURLToPath(import.meta.url))), 'corpus', 'Catacomb3D');
const arg = (k, d = null) => process.argv.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) ?? d;
const home = (p) => p.replace(/^~/, process.env.HOME ?? '');
const data = home(arg('data', ''));
if (!data) { console.error('--data=<directory with CAT3D.EXE and EGAGRAPH.C3D> is required'); process.exit(2); }
const out = home(arg('out', join(data, 'static')));
const own = (name) => readFileSync(join(data, readdirSync(data).find((f) => f.toUpperCase() === name) ?? name));
const image = unlzexe(own('CAT3D.EXE')), graph = own('EGAGRAPH.C3D');
const segment = (name) => Buffer.from(readOmf(new Uint8Array(readFileSync(join(TREE, name)))).segments[0].bytes);
const after = (name, align) => {
  const b = segment(name), at = image.indexOf(b);
  if (at < 0) throw new Error(`${name} is not in this CAT3D.EXE: another edition, whose sound is not the source's either`);
  return Math.ceil((at + b.length) / align) * align;
};

/** The object file `name` with its one segment's bytes replaced (OMF: LEDATA records, each ending in a checksum). */
function rewritten(name, bytes) {
  const b = Buffer.from(readFileSync(join(TREE, name)));
  let done = 0;
  for (let p = 0; p + 3 <= b.length && b[p]; p += 3 + b.readUInt16LE(p + 1)) {
    if (b[p] !== 0xa0) continue;
    const end = p + 3 + b.readUInt16LE(p + 1) - 1, at = b.readUInt16LE(p + 4);
    bytes.copy(b, p + 6, at, at + end - (p + 6));
    done += end - (p + 6);
    b[end] = -b.subarray(p, end).reduce((s, x) => s + x, 0) & 0xff;
  }
  if (done !== bytes.length) throw new Error(`${name}: ${done} bytes of ${bytes.length} replaced`);
  return b;
}

const headAt = after('C3DAHEAD.OBJ', 16), dictAt = after('C3DADICT.OBJ', 1);
const head = image.subarray(headAt, headAt + segment('C3DEHEAD.OBJ').length), dict = image.subarray(dictAt, dictAt + segment('C3DEDICT.OBJ').length);
const offsets = Array.from({ length: head.length / 3 }, (_, i) => head.readUIntLE(3 * i, 3)), real = offsets.filter((o) => o !== 0xffffff);
if (offsets[0] !== 0 || real.some((o, i) => i && o < real[i - 1]) || real.at(-1) !== graph.length) throw new Error(`no EGA header after audiohead: it does not end at EGAGRAPH.C3D's ${graph.length} bytes`);
mkdirSync(out, { recursive: true });
for (const [name, bytes] of [['C3DEHEAD.OBJ', head], ['C3DEDICT.OBJ', dict]]) writeFileSync(join(out, name), rewritten(name, bytes));
console.log(`${out}: EGAhead (${offsets.length} offsets, the last EGAGRAPH.C3D's length) and EGAdict of this CAT3D.EXE`);
