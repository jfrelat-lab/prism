// gates.mjs — run every tools/gate-*.mjs and say, of each, PASS, SKIP or FAIL.
//
// Three verdicts, because two kept failing to mean anything: a gate that could not run for want of
// something the repository does not ship (a corpus, game data, a container package) exits 77 through
// tools/gate-skip.mjs and is counted as SKIPPED, never as red. Before this, two gates were red on
// every run for weeks -- one wanted Quake's data, one had a real failure -- and "50 of 52" became a
// number nobody read. Now the exit status is non-zero only when a gate that ran said no.
//
//   node tools/gates.mjs [substring...]          run all, or those whose name contains one of them
//   node tools/gates.mjs --jobs=6                six gates at a time (default: half the cores, at most 6)
//   node tools/gates.mjs --for=uniform4fv        those that make a WebGL call, run a function, load a file, or that the
//                                              uncommitted changes concern (--for=diff): tools/gates-index.mjs
//   node tools/gates.mjs --index [substring...]  run them recorded, for --for to choose by
//                                              (recording slows a gate: one that times itself may then fail, and counts all the same)
//   node tools/gates.mjs --skip=lua              all but those whose name contains a --skip value
// Game data is found by tools/game-data.mjs: ~/games/<name>, or the variable it names.
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { cpus } from 'node:os';
import { SKIP_CODE } from './gate-skip.mjs';
import { allGates, collect, gatesFor, readIndex, writeIndex } from './gates-index.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const filters = args.filter((a) => !a.startsWith('--'));
const skips = args.filter((a) => a.startsWith('--skip=')).flatMap((a) => a.slice(7).split(',')).filter(Boolean);
const wanted = args.filter((a) => a.startsWith('--for=')).flatMap((a) => a.slice(6).split(',')).filter(Boolean);
const chosen = wanted.length ? gatesFor(wanted) : null, INDEX = args.includes('--index'), recorded = new Map();
if (chosen) console.log(`for ${wanted.join(', ')}: ${chosen.gates.length} gates${chosen.missing.length ? `; ${chosen.missing.length} never recorded, not run` : ''}\n`);
const gates = (chosen?.gates ?? allGates())
  .filter((f) => !filters.length || filters.some((s) => f.includes(s)))
  .filter((f) => !skips.some((s) => f.includes(s)));
if (skips.length) console.log(`not run, by request: every gate matching ${skips.join(', ')}\n`);

/*
 * IN PARALLEL. The gates are independent processes: each writes its own names in the oracle's
 * shared directory (compileRun names its files by pid), so several run at once. Two things are
 * scheduled rather than left to chance:
 *
 *   the LONGEST FIRST, by the durations the last run recorded (dist/gate-times.json): the run cannot
 *   end before its longest gate does, so that one has to start at once, not last;
 *   the MAME gates ONE AT A TIME: each builds a program of 12,000-23,000 functions in a heap of up
 *   to 12 GB, and two of them together are what this machine's memory would not hold.
 *
 * Results print as gates finish; the summary is in name order.
 */
const TIMES = join(ROOT, 'dist/gate-times.json');
let times = {};
try { times = JSON.parse(readFileSync(TIMES, 'utf8')); } catch { /* first run: name order */ }
const jobsArg = args.find((a) => a.startsWith('--jobs='));
const JOBS = Math.max(1, jobsArg ? +jobsArg.slice(7) : Math.min(6, Math.floor(cpus().length / 2)));
const HEAVY = (g) => /^gate-mame/.test(g);
/*
 * PROGRESS (--progress, and always with --jobs=1): each gate announces itself with how long it took
 * last time and how much is left, and its own `ok` / `FAIL` lines are shown as they come rather than
 * after it ends -- a long run that can be watched, and stopped knowing where it was.
 */
const PROGRESS = args.includes('--progress') || JOBS === 1;
let started = 0, leftSecs = gates.reduce((t, g) => t + (times[g] ?? 60), 0);
const mmss = (secs) => `${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, '0')}`;
const queue = [...gates].sort((x, y) => (times[y] ?? 0) - (times[x] ?? 0));
const rows = [];
const t0 = Date.now();
let running = 0, heavyRunning = 0;
await new Promise((resolve) => {
  const next = () => {
    if (!queue.length && !running) { resolve(); return; }
    while (running < JOBS && queue.length) {
      const i = queue.findIndex((g) => !HEAVY(g) || !heavyRunning);
      if (i < 0) break;
      const [g] = queue.splice(i, 1);
      running++; if (HEAVY(g)) heavyRunning++;
      const t = Date.now();
      let out = '';
      if (PROGRESS) {
        started++;
        console.log(`> [${started}/${gates.length}] ${g}  (last ${times[g] ? mmss(times[g]) : '?'}, about ${mmss(leftSecs)} left)`);
        leftSecs -= times[g] ?? 60;
      }
      const trace = INDEX ? mkdtempSync(join(tmpdir(), 'gate-trace-')) : null, env = { ...process.env };
      if (trace) Object.assign(env, { NODE_V8_COVERAGE: trace, PRISM_GATE_TRACE: trace, NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --import=${pathToFileURL(join(ROOT, 'tools/gate-trace.mjs')).href}` });
      const child = spawn('node', ['--import', pathToFileURL(join(ROOT, 'tools/gate-preload.mjs')).href, join(ROOT, 'tools', g)], { cwd: ROOT, env });
      let pending = '';
      const show = (d) => {
        if (!PROGRESS) return;
        pending += d;
        const lines = pending.split('\n');
        pending = lines.pop();
        for (const l of lines) if (/^(ok|FAIL)\b/.test(l.trim()) || /^ {5,}\S/.test(l)) console.log(`    ${l.trim().slice(0, 140)}`);
      };
      child.stdout.on('data', (d) => { out += d; show(d); });
      child.stderr.on('data', (d) => { out += d; });
      child.on('close', (status) => {
        running--; if (HEAVY(g)) heavyRunning--;
        const secs = (Date.now() - t) / 1000;
        const lines = out.trim().split('\n');
        const verdict = status === 0 ? 'PASS' : status === SKIP_CODE ? 'SKIP' : 'FAIL';
        const line = verdict === 'SKIP' ? (lines.find((l) => l.startsWith('SKIP:')) ?? '').slice(6) : lines.at(-1) ?? '';
        rows.push({ g, verdict, secs, line });
        if (verdict !== 'SKIP' && !INDEX) times[g] = Math.round(secs);
        if (trace) { if (verdict !== 'SKIP') recorded.set(g, collect(trace)); rmSync(trace, { recursive: true, force: true }); }
        console.log(`${verdict} ${g.padEnd(30)} ${secs.toFixed(0).padStart(4)}s  ${line.length > 96 ? `${line.slice(0, 95)}…` : line}`);
        // A failure shows its end: where nothing else keeps the output (a CI log), the last line alone
        // was Node's version under a stack trace.
        // And every line that names a failing check (FAIL, BAD, WRONG) above that end, each with the two lines
        // that follow it (its detail): a gate of many checks puts its failures far from its last 25 lines.
        if (verdict === 'FAIL') {
          const end = Math.max(0, lines.length - 25), early = [];
          for (let i = 0; i < end; i++) if (/^(FAIL|BAD|WRONG)\b/.test(lines[i].trim())) for (let j = i; j < Math.min(i + 3, end); j++) if (!early.includes(j)) early.push(j);
          for (const j of early.slice(0, 60)) console.log(`    : ${lines[j].slice(0, 200)}`);
          for (const l of lines.slice(end)) console.log(`    | ${l.slice(0, 200)}`);
        }
        next();
      });
    }
  };
  next();
});
rows.sort((x, y) => x.g.localeCompare(y.g));
mkdirSync(dirname(TIMES), { recursive: true });
writeFileSync(TIMES, JSON.stringify(times, null, 1) + '\n');
if (INDEX) {
  const index = readIndex(), all = new Set(allGates()); for (const g of index.keys()) if (!all.has(g)) index.delete(g);
  for (const [g, e] of recorded) index.set(g, e);
  writeIndex(index); console.log(`\nrecorded ${recorded.size} gates; the index has ${index.size} of ${all.size}`);
}
const busy = rows.reduce((t, r) => t + r.secs, 0);
console.log(`\n${JOBS} at a time: ${((Date.now() - t0) / 1000).toFixed(0)} s for ${busy.toFixed(0)} s of gates`);
const n = (v) => rows.filter((r) => r.verdict === v).length;
console.log(`\n${rows.length} gates: ${n('PASS')} pass, ${n('SKIP')} skipped, ${n('FAIL')} FAILED`);
for (const r of rows.filter((x) => x.verdict === 'FAIL')) console.log(`  FAILED ${r.g}`);
process.exit(n('FAIL') ? 1 : 0);
