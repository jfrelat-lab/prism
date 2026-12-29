// mirage-dos-run.mjs — run a DOS program on MIRAGE-DOS with MIRAGE's 80-bit x87 (src/fpu-exact.js) and print
// what it prints through DOS. MIRAGE's own tools/dos/run.mjs keeps its default x87, which computes in doubles,
// as DOSBox-X's does: a C library's float conversion run on either prints digits no 387 prints.
//
//   node tools/mirage-dos-run.mjs <PROG.EXE>     (MIRAGE: $PRISM_MIRAGE, else ../mirage)
// The program's directory is C:\ and the current directory. Exit status 125 on a fault, 124 if it does not end.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIRAGE = resolve(process.env.PRISM_MIRAGE ?? join(ROOT, '..', 'mirage'));
const from = (p) => import(pathToFileURL(join(MIRAGE, p)).href);
const { VFS } = await from('src/vfs.js');
const { makeMachine } = await from('tools/harness.mjs');
const { installFPUExact } = await from('src/fpu-exact.js');

const prog = process.argv[2];
const vfs = new VFS(), dir = dirname(prog);
for (const name of readdirSync(dir)) {
  const p = join(dir, name);
  if (statSync(p).isFile()) vfs.addFile('\\' + name.toUpperCase(), new Uint8Array(readFileSync(p)));
}
vfs.chdir('\\');
const { mc, dos } = makeMachine({ vfs, cpu: '586' });
// Before the first block is translated: the recompiler reads cpu.x87exact when it translates.
installFPUExact(mc.cpu);
let fault = null;
mc.onError = (e) => { fault = e; };
const out = [];
dos.onPrint = (ch) => out.push(ch & 0xff);
dos.load(new Uint8Array(readFileSync(prog)), '', 'C:\\' + basename(prog).toUpperCase());
while (!dos.programDone && !fault && !mc.blocked && mc.cpu.cycles < 2e10) mc.runSlice(200000);
process.stdout.write(Buffer.from(out));
if (fault) { console.error('mirage-dos-run:', String(fault.message || fault).split('\n')[0]); process.exitCode = 125; }
else if (!dos.programDone) { console.error('mirage-dos-run: the program did not end'); process.exitCode = 124; }
