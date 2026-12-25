// gate-jpeg.mjs — src/env/jpeg.js against the IJG's libjpeg 6b, built by gcc: the same pixels, to the bit.
//
// cjpeg makes the images from libjpeg's own test picture: every sampling, sequential and progressive, optimised
// tables, restart intervals, coarse and fine quantisation, grey; cropped so that no size is a multiple of a unit.
// Then the same files cut short, and with a restart marker lost. djpeg says what each one is.
//
//   node tools/gate-jpeg.mjs [--capture]      --capture needs corpus/jpeg-6b and the oracle container
import { readFileSync, writeFileSync, cpSync, existsSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FILE = join(ROOT, 'src', 'env', 'jpeg.js'), GOLDEN = join(ROOT, 'goldens', 'jpeg.json');
const sha = (b) => createHash('sha256').update(b).digest('hex');

if (process.argv.includes('--capture')) {
  const { sh, SCRATCH } = await import('./oracle.mjs');
  const src = join(ROOT, 'corpus', 'jpeg-6b'), dir = join(SCRATCH, 'jpeg-gate');
  if (!existsSync(src)) { console.log(`--capture needs ${src}`); process.exit(1); }
  if (!existsSync(join(dir, 'djpeg'))) {
    rmSync(dir, { recursive: true, force: true }); cpSync(src, dir, { recursive: true });
    const r = sh('cd jpeg-gate && CC=gcc ./configure >/dev/null && make cjpeg djpeg 2>&1 | tail -3'); if (r.code || !existsSync(join(dir, 'djpeg'))) throw new Error(r.stdout + r.stderr);
  }
  // The test picture's first w x h pixels, a .ppm.
  const ppm = readFileSync(join(src, 'testimg.ppm')), [head, W] = ppm.toString('latin1', 0, 40).match(/^P6\s+(\d+)\s+\d+\s+255\s/);
  const crop = (w, h) => Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`), ...Array.from({ length: h }, (_, y) => ppm.subarray(head.length + 3 * W * y, head.length + 3 * (W * y + w)))]);
  const make = [];
  for (const [w, h] of [[61, 45], [16, 16], [3, 5], [1, 1], [129, 7]]) for (const s of ['1x1', '2x1', '1x2', '2x2', '4x1', '4x2', '2x2,1x2,1x1', '1x1,2x2,1x1', '3x1'])
    for (const o of ['', '-progressive']) make.push([w, h, `-sample ${s} ${o}`]);
  for (const o of ['-quality 5', '-quality 100', '-quality 100 -progressive', '-grayscale', '-grayscale -progressive', '-optimize', '-restart 3B', '-restart 1 -progressive', '-quality 20 -restart 2B -sample 1x1']) make.push([61, 45, o]);
  const cases = [], answer = (name, bytes) => cases.push({ name, bytes: Buffer.from(bytes) });
  // One call of the container for all the files of a step, four at a time.
  const all = (jobs) => { writeFileSync(join(dir, 'jobs'), jobs.join('\n') + '\n'); const r = sh('cd jpeg-gate && xargs -P 4 -d "\\n" -n 1 sh -c < jobs 2>&1'); return r.stdout; };
  make.forEach(([w, h], i) => writeFileSync(join(dir, `in${i}.ppm`), crop(w, h)));
  const said = all(make.map(([, , o], i) => `./cjpeg ${o} -outfile out${i}.jpg in${i}.ppm`)); if (said.replace(/^Caution: .*$/gm, '').trim()) throw new Error(said);
  make.forEach(([w, h, o], i) => answer(`${w}x${h} ${o}`.trim(), readFileSync(join(dir, `out${i}.jpg`))));
  for (const f of ['testimg.jpg', 'testprog.jpg', 'testorig.jpg']) answer(f, readFileSync(join(src, f)));
  const byName = (n) => cases.find((c) => c.name === n).bytes;
  const testimg = byName('testimg.jpg');
  for (const n of [5000, 3001, 1200, 640]) answer(`testimg.jpg, its first ${n} bytes`, testimg.subarray(0, n));
  const rst = byName('61x45 -restart 3B'), marks = [...rst.keys()].filter((i) => rst[i] === 0xff && rst[i + 1] >= 0xd0 && rst[i + 1] <= 0xd7);
  for (const k of [0, 2]) answer(`61x45 -restart 3B, marker ${k} lost`, Buffer.concat([rst.subarray(0, marks[k]), rst.subarray(marks[k] + 2)]));
  const cmyk = Buffer.from(testimg); cmyk[testimg.indexOf(Buffer.from([0xff, 0xc0])) + 1] = 0xc9; answer('arithmetic coding', cmyk);
  answer('no JPEG', Buffer.from('BM, or anything else'));
  cases.forEach((c, i) => { writeFileSync(join(dir, `case${i}.jpg`), c.bytes); rmSync(join(dir, `case${i}.ppm`), { force: true }); });
  // Status 2 is a warning (a cut file), the picture written all the same; 1 is a refusal.
  all(cases.map((_c, i) => `./djpeg -outfile case${i}.ppm case${i}.jpg 2>/dev/null; [ $? = 1 ] && rm -f case${i}.ppm; true`));
  const told = cases.map(({ name, bytes }, i) => {
    const f = join(dir, `case${i}.ppm`), jpeg = bytes.toString('base64'); if (!existsSync(f)) return { name, jpeg, size: null, sha: null };
    const out = readFileSync(f), m = out.toString('latin1', 0, 40).match(/^P([56])\s+(\d+)\s+(\d+)\s+255\s/), px = out.subarray(m[0].length);
    return { name, jpeg, size: `${m[2]}x${m[3]}`, sha: sha(m[1] === '5' ? Buffer.from(Array.from(px, (v) => [v, v, v]).flat()) : px) };
  });
  writeFileSync(GOLDEN, `${JSON.stringify({ reference: "the IJG's cjpeg and djpeg 6b, gcc, with their defaults", cases: told }, null, 1)}\n`);
}

const { cases } = JSON.parse(readFileSync(GOLDEN, 'utf8'));
let bad = 0;
const report = (ok, what, detail = '') => { if (!ok) bad++; console.log(`${ok ? '  ok ' : ' BAD '} ${what.padEnd(66)} ${detail}`); };
function wrong(decode) {
  return cases.filter((c) => {
    let r; try { r = decode(new Uint8Array(Buffer.from(c.jpeg, 'base64'))); } catch { return true; }
    if (!r || !c.size) return !!r !== !!c.size;
    const px = Buffer.alloc(3 * r.px.length); r.px.forEach((v, i) => { px[3 * i] = v >> 16; px[3 * i + 1] = v >> 8; px[3 * i + 2] = v; });
    return `${r.w}x${r.h}` !== c.size || sha(px) !== c.sha;
  }).map((c) => c.name);
}
const off = wrong((await import(pathToFileURL(FILE).href)).decodeJPEG);
report(!off.length && cases.length > 100 && cases.some((c) => !c.size), `${cases.length} images decode as libjpeg 6b decodes them`, off.length ? `${off.length} differ: ${off.slice(0, 12).join('; ')}` : '');
const source = readFileSync(FILE, 'utf8');
for (const [what, from, to] of [
  ['one constant of the DCT is off by one', '* 15137', '* 15138'],
  ['the rounding of the chroma does not alternate', '[1, 2, 2]', '[2, 2, 2]'],
  ['chroma rows come from below only', 'y & 1 ? 1 : -1', 'y & 1 ? 1 : 1'],
  ['a progressive scan does not refine', 'if (bit() && !(z[i] & one))', 'if (bit() && 0)'],
  ['restarts keep the last grey', 'eobrun = 0; for (const c of comps) c.pred = 0;', 'eobrun = 0;'],
  ['green rounds down', '46802 * cr + 32768', '46802 * cr'],
]) {
  if (!source.includes(from)) { report(false, `control: ${what}`, 'its text is not in the source'); continue; }
  const m = wrong((await import(`data:text/javascript;base64,${Buffer.from(source.replace(from, to)).toString('base64')}`)).decodeJPEG);
  report(m.length > 0, `control: ${what}`, m.length ? `${m.length} images differ` : 'went UNNOTICED');
}
console.log(bad ? `\ngate-jpeg: ${bad} BAD` : '\nJPEG images decode as libjpeg decodes them.');
process.exit(bad ? 1 : 0);
