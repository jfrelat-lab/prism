// hle.js — a PRISM program as ONE executable file a kernel can exec, and the host-side runner for it.
//
// MIRAGE-LINUX runs a file that begins "\0hle <kind>\n" as a JavaScript process in a Worker, its system
// calls served by the kernel (MIRAGE's src/node/host.js; its `hle` layer in tools/oasis.mjs writes the
// magic). A PRISM program is the kind "prism": the magic, one line of JSON naming the PRISM revision
// that emitted it, then the static bundle (src/compile.js snapshotProgram: the memory image and the
// emitted JavaScript). One file, so `cp prog /tmp/x; /tmp/x` and a re-exec through argv[0] work.
//
//   "\0hle prism\n"                         11 bytes
//   <header>\n                              JSON on one line (no newline inside), UTF-8:
//       { format: 1, prism: <hash of PRISM's src/>, commit: <git commit or null>, name,
//         env: [environment names, 'kernel' among them], meta: <snapshot meta>,
//         image: <bytes of image>, js: <bytes of JavaScript> }
//   <image>                                 header.image bytes: the 64 KB pages meta.pages lists
//   <js>                                    header.js bytes, UTF-8: the emitted module's source
//
// Browser-safe: nothing here touches node:*. The bundle runs only on the PRISM runtime of the revision
// that emitted it (the emitted code names that revision's runtime services); a host that knows its own
// revision passes it as `expectPrism` and a mismatch is refused by name rather than run.
import { loadSnapshot, bindLateBuiltins } from './compile.js';
import { buildEnv } from './env/registry.js';

export const HLE_MAGIC = '\0hle prism\n';
export const HLE_FORMAT = 1;
const MAGIC = Uint8Array.from(HLE_MAGIC, (c) => c.charCodeAt(0));

/** Is it a PRISM executable? */
export const isHlePrism = (b) => !!b && b.length >= MAGIC.length && MAGIC.every((c, i) => b[i] === c);

/**
 * The executable file of a snapshot. `env` must name 'kernel': a process's C library is the kernel's.
 * `prism` is the emitting revision (src/build-cache.js prismHash() in Node).
 */
export function writeHle({ meta, image, src }, { name = 'prog', env = ['kernel'], prism, commit = null }) {
  if (!env.includes('kernel')) throw new Error(`an hle bundle runs as a process: its environment must name 'kernel' (has: ${env.join(' ')})`);
  if (!prism) throw new Error('an hle bundle must name the PRISM revision that emitted it');
  const js = new TextEncoder().encode(src);
  const header = new TextEncoder().encode(`${JSON.stringify({ format: HLE_FORMAT, prism, commit, name, env, meta, image: image.length, js: js.length })}\n`);
  const out = new Uint8Array(MAGIC.length + header.length + image.length + js.length);
  out.set(MAGIC, 0);
  out.set(header, MAGIC.length);
  out.set(image, MAGIC.length + header.length);
  out.set(js, MAGIC.length + header.length + image.length);
  return out;
}

/** The header and the snapshot of an executable file. Throws by name on anything that is not one. */
export function readHle(bytes) {
  if (!isHlePrism(bytes)) throw new Error('not a PRISM executable (no "\\0hle prism\\n" magic)');
  const nl = bytes.indexOf(10, MAGIC.length);
  if (nl < 0) throw new Error('PRISM executable: its header line is not terminated');
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(MAGIC.length, nl)));
  if (header.format !== HLE_FORMAT) throw new Error(`PRISM executable: format ${header.format}, and this runtime reads ${HLE_FORMAT}`);
  const at = nl + 1;
  if (bytes.length !== at + header.image + header.js) throw new Error(`PRISM executable: ${bytes.length} bytes, its header says ${at + header.image + header.js}`);
  const image = bytes.subarray(at, at + header.image);
  const src = new TextDecoder().decode(bytes.subarray(at + header.image));
  return { header, snapshot: { meta: header.meta, image, src } };
}

/**
 * Run a loaded program as a process of `kernel` (the interface of docs/ARCHITECTURE.md): its C library
 * is the `kernel` environment, its arguments the kernel's argv. Returns the exit status, after calling
 * kernel.exit(status). An error that is not the program leaving (a trap, a defect) propagates, so that
 * the host reports it its own way (MIRAGE's worker: FAIL).
 */
export function runProcess(program, env, kernel) {
  buildEnv(program.M, env, { kernel: { kernel } });
  bindLateBuiltins(program);
  const { code } = program.run(kernel.argv?.length ? [...kernel.argv] : ['prog']);
  kernel.exit(code);
  return code;
}

/**
 * Run a PRISM executable. `kernel` is the interface; `argv` and `envp`, when given, stand for the
 * kernel's own; `expectPrism` is the host's PRISM revision, refused when the file's differs.
 */
export function runBundle(bytes, { kernel, argv, envp, expectPrism = null }) {
  const { header, snapshot } = readHle(bytes);
  if (expectPrism && header.prism !== expectPrism) {
    throw new Error(`PRISM executable '${header.name}' was emitted by PRISM ${header.prism.slice(0, 12)}, and this runtime is ${expectPrism.slice(0, 12)}`);
  }
  const k = argv || envp ? Object.create(kernel, { argv: { value: argv ?? kernel.argv }, envp: { value: envp ?? kernel.envp } }) : kernel;
  return runProcess(loadSnapshot(snapshot), header.env, k);
}

