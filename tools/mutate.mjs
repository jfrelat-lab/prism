// mutate.mjs — red controls for the compiler: a module's text changed as it is loaded, in a child process.
//
// Nothing is written beside the sources, so gates that run at the same time never see the change. The gate calls
// mutating() before it imports src/, prints its verdict early when that is true, and starts itself with redWith().
import { execFile, spawnSync } from 'node:child_process';

/** Whether this process is a control: its change is then in place for every module imported from here on. */
export async function mutating() {
  if (process.argv[2] !== '--mutate') return false;
  await import(changing(...JSON.parse(process.argv[3])));
  return true;
}

const url = (js) => `data:text/javascript,${encodeURIComponent(js)}`;
/** A module that makes the change for whatever is imported after it: for a child's `--import`. */
export const changing = (file, from, to) => url(`import { register } from 'node:module'; register(${JSON.stringify(url(`export async function load(u, c, n) { const r = await n(u, c); if (!u.endsWith(${JSON.stringify(file)})) return r;
    const s = String(r.source); if (s.split(${JSON.stringify(from)}).length !== 2) throw new Error('the text to change is not there once'); return { ...r, source: s.replace(${JSON.stringify(from)}, () => ${JSON.stringify(to)}) }; }`))});`);

/** emit.js writes a function only when the IR does not: a control that changes it runs without the IR. */
export const without = (file) => (file.endsWith('emit.js') ? { env: { ...process.env, PRISM_IR: '0' } } : {});

/** The names on the control's `wrong:` line, or null with why it did not run. */
export function redWith(gate, file, from, to) {
  const r = spawnSync(process.execPath, [gate, '--mutate', JSON.stringify([file, from, to])], { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL', ...without(file) });
  if (r.error?.code === 'ETIMEDOUT') return { seen: ['endless'], why: 'the program never ended' };
  const seen = /^wrong: (.*)$/m.exec(r.stdout)?.[1];
  return { seen: seen?.split(' ') ?? null, why: seen ?? `did not run: ${r.stderr.slice(0, 200)}` };
}

/** Several controls, `jobs` at a time: [{ title, file, change: [from, to] }] -> the same with { seen, why }, in order. */
export async function redAll(gate, controls, jobs = 4) {
  const out = [], next = controls.entries();
  const one = ({ file, change }) => new Promise((done) => {
    /*
     * Not execFile's `timeout`: a gate whose own work blocks its event loop past it (gate-msvcasm's replay on CI) has
     * the timer fire before the child's end is read, and execFile then destroys the pipes of a child that had
     * finished and answers exit 0 with no output. This timer first lets one poll phase read what is there.
     */
    let endless = false;
    const child = execFile(process.execPath, [gate, '--mutate', JSON.stringify([file, ...change])], { encoding: 'utf8', maxBuffer: 1 << 26, ...without(file) }, (e, stdout, stderr) => {
      clearTimeout(timer);
      if (endless) return done({ seen: ['endless'], why: 'the program never ended' });
      const seen = /^wrong: (.*)$/m.exec(stdout)?.[1];
      // Without its `wrong:` line, how the child ended: an empty stderr alone said nothing (CI, 2026-12-31).
      const end = e?.signal ? `killed by ${e.signal}` : `exit ${e?.code ?? 0}`;
      done({ seen: seen?.split(' ') ?? null, why: seen ?? `did not run (${end}): ${stderr.slice(0, 200) || `stdout ends ${JSON.stringify(stdout.slice(-120))}`}` });
    });
    const timer = setTimeout(() => setImmediate(() => { if (child.exitCode === null && child.signalCode === null) { endless = true; child.kill('SIGKILL'); } }), 60000);
  });
  await Promise.all(Array.from({ length: jobs }, async () => { for (const [i, c] of next) out[i] = { ...c, ...await one(c) }; }));
  return out;
}
