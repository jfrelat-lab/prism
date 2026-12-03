// thread.js — one POSIX thread of the program running in worker.js (src/runtime/threads.js).
//
// The page starts it when the program's worker asks (a 'thread' message), and hands it what that
// worker sent: the shared memory, the scheduler's control block, and the program's code -- its emitted
// source, or the URL of the static bundle it was loaded from.
import { runThread } from '../src/runtime/threads.js';
import { attachThread } from '../src/compile.js';

/*
 * The bundle's module, as worker.js imported it: a .gz one (tools/site.mjs gzips a file over what a static
 * host takes -- Blender's 79 MB) is inflated here and imported from a blob. The magic number decides, not
 * the name: a host that sent it with Content-Encoding: gzip has had the browser inflate it already.
 */
async function importModule(url) {
  if (!url.endsWith('.gz')) return import(url);
  const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
  const js = bytes[0] === 0x1f && bytes[1] === 0x8b
    ? await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : bytes;
  return import(URL.createObjectURL(new Blob([js], { type: 'text/javascript' })));
}

self.onmessage = async (e) => {
  const init = e.data;
  if (init.module) init.factory = (await importModule(init.module)).factory;
  runThread(init, attachThread);
  self.close();
};
