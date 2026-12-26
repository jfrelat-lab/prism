// mirage-run.mjs — one i386 Linux program under MIRAGE, the sibling recompiler (~/Projects/mirage): x86 machine code to
// JavaScript, where PRISM starts from the source.
//
//   node tools/bench/mirage-run.mjs <static i386 executable> <file its output goes to> [arguments...]  < its input
//
// The last line on stderr is `@@ <exit status> <microseconds>`, loading the executable included.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const src = (f) => import(pathToFileURL(join(process.env.HOME, 'Projects/mirage/src', f)).href);
const { Machine } = await src('machine.js'), { installLinux } = await src('linux.js');
const [exe, to, ...args] = process.argv.slice(2), LIMIT = 300000;
const image = new Uint8Array(readFileSync(exe)), out = [];
const mc = new Machine({ memSize: 256 << 20, ramSize: 256 << 20, cpu: 'pentium4' });
const lx = installLinux(mc, { onOutput: (fd, b) => out.push(Buffer.from(b)) });
lx.mkdir('/w');
lx.addFile('/w/bench', image);
lx.chdir('/w');
lx.epoch = 1700000000;
lx.stdin = new Uint8Array(readFileSync(0));
const t0 = performance.now();
lx.load(lx.readFile('/w/bench'), ['/w/bench', ...args], []);
while (!lx.done && performance.now() - t0 < LIMIT) { mc.runSlice(200000); if (mc.pending) await lx.settle(); }
const us = Math.round((performance.now() - t0) * 1000);
writeFileSync(to, Buffer.concat(out));
console.error(`@@ ${lx.done ? lx.status : `not finished in ${LIMIT / 1000} s`} ${us}`);
