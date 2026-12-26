// mutate.mjs — red controls for the compiler: a module's text changed as it is loaded, in a child process.
//
// Nothing is written beside the sources, so gates that run at the same time never see the change. The gate calls
// mutating() before it imports src/, prints its verdict early when that is true, and starts itself with redWith().
import { spawnSync } from 'node:child_process';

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
  const r = spawnSync(process.execPath, [gate, '--mutate', JSON.stringify([file, from, to])], { encoding: 'utf8', ...without(file) });
  const seen = /^wrong: (.*)$/m.exec(r.stdout)?.[1];
  return { seen: seen?.split(' ') ?? null, why: seen ?? `did not run: ${r.stderr.slice(0, 200)}` };
}
