// hle-net.mjs — several PRISM executables as processes of one machine, sharing TCP on 127.0.0.1
// (src/host/loopnet.js): each runs in a Worker against this machine's files (nodefs-kernel.js), the
// hub in this thread. A FreeCiv server and its client, without MIRAGE.
//
//   node tools/hle-net.mjs [--cwd=DIR] [--timeout=S] -- [@S] <exe> [args...] -- [@S] <exe> [args...] ...
//
// `@S` starts that process S seconds after the first. Their stdout and stderr are this terminal's;
// stdin is never readable. It ends when every process has exited, or after --timeout (default 120 s),
// and exits with the first nonzero status (124 on the timeout).
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, isMainThread, workerData } from 'node:worker_threads';

const SELF = fileURLToPath(import.meta.url);

if (!isMainThread) {
  const { runBundle } = await import('../src/hle.js');
  const { nodeFsKernel } = await import('../src/host/nodefs-kernel.js');
  const { netClient } = await import('../src/host/loopnet.js');
  const { exe, args, cwd, channel, pid } = workerData;
  const kernel = nodeFsKernel({ cwd, argv: [exe, ...args], envp: Object.entries(process.env).map(([k, v]) => `${k}=${v}`), stdin: 'never',
    stdout: 'inherit', stderr: 'inherit', net: netClient(channel), pid });
  let status;
  try { status = runBundle(new Uint8Array(readFileSync(exe)), { kernel }); } catch (e) { process.stderr.write(`hle-net: ${exe}: ${e.stack}\n`); status = 70; }
  process.exit(status);
} else {
  const argv = process.argv.slice(2);
  const opt = (name, dflt) => { const a = argv.find((x) => x.startsWith(`--${name}=`)); return a ? a.slice(name.length + 3) : dflt; };
  const cwd = resolve(opt('cwd', process.cwd())), timeout = Number(opt('timeout', 120));
  const procs = [];
  let cur = null;
  for (const a of argv.slice(argv.indexOf('--'))) {
    if (a === '--') { cur = { after: 0, exe: null, args: [] }; procs.push(cur); continue; }
    if (!cur.exe && /^@\d+(\.\d+)?$/.test(a)) cur.after = Number(a.slice(1));
    else if (!cur.exe) cur.exe = resolve(a);
    else cur.args.push(a);
  }
  if (argv.indexOf('--') < 0 || !procs.length || procs.some((p) => !p.exe)) {
    console.error('usage: node tools/hle-net.mjs [--cwd=DIR] [--timeout=S] -- [@S] <exe> [args...] -- ...');
    process.exit(2);
  }
  const { makeLoopNet } = await import('../src/host/loopnet.js');
  const net = makeLoopNet();
  const workers = [];
  let first = 0, left = procs.length;
  const done = (code) => { for (const w of workers) w.terminate(); process.exit(code); };
  const timer = setTimeout(() => { console.error(`hle-net: still running after ${timeout} s`); done(124); }, timeout * 1000);
  procs.forEach((p, i) => setTimeout(() => {
    // the stack an emitted program needs, as --stack-size=7000 gives the main thread
    const w = new Worker(SELF, { workerData: { exe: p.exe, args: p.args, cwd, channel: net.attach(), pid: 1000 + i }, resourceLimits: { stackSizeMb: 16 } });
    workers.push(w);
    w.on('exit', (code) => {
      console.error(`hle-net: ${p.exe.split('/').pop()} exited ${code}`);
      if (code && !first) first = code;
      if (!--left) { clearTimeout(timer); done(first); }
    });
  }, p.after * 1000));
}
