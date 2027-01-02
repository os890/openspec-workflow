// What a project's Claude Code sessions did when: read from the session records (transcripts), for the chart "Cycle time per
// change". Coarse, and only what the records of every project say: the model works, a command that runs tests, other
// commands and tools, sub-agents that review, other sub-agents, a question waits for the user. Each moment has one of them
// (split), so they add up. A command runs tests when its name says so (TEST), its output has the result of a test runner
// (RESULT: tests often run in a script of any name), or tools/run-tests.sh noted the end of a run meanwhile; all of it
// counts, also what it builds. The records can be large (gigabytes), so a worker thread reads them, only what is new since
// the last time; what was found is kept in the state folder, also once Claude Code has deleted the records.
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const VERSION = 7; // of the kept state: another one is read anew
// a script or program of a JavaScript project, after the runner's own options
const JS = '(?:pnpm|np[mx]|yarn|bunx?)(?: -\\S+(?: (?!run |exec |test|e2e)[^-\\s]\\S*)?)*(?: run| exec)?(?: -\\S+)*';
const TEST = new RegExp('^(?:' + [
  'cargo(?: \\+\\S+)? (?:test|nextest|llvm-cov|mutants)', `${JS} (?:(?:ng )?(?:\\w+:)?(?:test|e2e)(?::[\\w:-]+)?|vitest|jest|playwright test)(?= |$)`, '(?:ng|go|dotnet|swift|deno|bun) test',
  '(?:vitest|jest|pytest|ctest|phpunit|rspec)\\b', 'playwright test', 'python[\\d.]* -m (?:pytest|unittest)', 'node\\b.*? --test\\b',
  '\\S*mvnw?\\b.*?\\b(?:test|verify)\\b', '\\S*gradlew?\\b.*?\\b(?:test|check)\\b', 'make\\b.*?\\b(?:test|check)\\b',
  '(?:(?:ba|z)?sh )?\\S*(?:verify|run-tests?|/tests?)\\.sh\\b',
].join('|') + ')');
// the result of a test runner in an output: maven, cargo, playwright and vitest, pytest, node --test, go, and our own proxy
const RESULT = /\bTests run: ?\d+|\btest result: (?:ok|FAILED)|\b\d+ (?:tests? )?(?:passed|failed)\b|^(?:ℹ|#) (?:pass|fail) \d+|^(?:ok|FAIL)\s+\S+\s+\d+\.\d+s$|^## tests (?:start|end) \d/m;
const ASKS = new Set(['AskUserQuestion', 'ExitPlanMode']);
// tools that only wait for a sub-agent (its own record says what it does) or a background command
const WAITS = new Set(['Agent', 'Task', 'TaskOutput', 'BashOutput', 'Monitor']);
const MAX = 4 * 3600e3; // longer: its session was closed meanwhile, and nobody knows when it ended
// Claude Code ends a shell command in front after its timeout (2 minutes, or what the call says) or moves it to the background,
// and allows 10 minutes: one that took longer waited for a permission, or the computer slept; only its timeout counts
const SHELL_MAX = 10 * 60e3, SHELL_TIMEOUT = 2 * 60e3;
const ANSWER_MAX = 15 * 60e3; // an answer of the model that takes longer is a pause (e.g. the computer slept)

const noHereDocs = (command) => String(command ?? '').replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\n|$)/g, '\n').replace(/\\\n/g, ' ');
// a shell command without its quoted texts, but with what a shell in it runs (bash -c "…", podman run … sh -c '…')
const unquoted = (command) => noHereDocs(command).replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, (q, at, all) => {
  if (!/(?:^|[\s/])(?:ba|z|da)?sh(?: -\w+)* -\w*c\s+$/.test(all.slice(Math.max(0, at - 80), at))) return '_';
  return `\n${unquoted(q[0] === '"' ? q.slice(1, -1).replace(/\\(["\\$`])/g, '$1') : q.slice(1, -1))}\n`;
});
// the test command in a shell command, short ("cargo test"), or null; one that is only quoted or in a here-document is none
export function testIn(command) {
  const text = unquoted(command);
  for (const part of text.split(/&&|\|\||[;|&\n(){}]/)) {
    const cmd = part.trim().replace(/^(?:(?:\w+=\S*|time|env|nice|caffeinate|exec|then|do|else|if|!|timeout(?: -\S+)* \S+)\s+)+/, '');
    const m = cmd.match(TEST);
    if (m && !/ --no-run\b/.test(cmd)) return m[0].replace(/\s+/g, ' ').slice(0, 60);
  }
  return null;
}
// how long the tests themselves took, as their runners say in the output (ms); null: it does not say. A line that is
// there twice (a log that is shown again) counts once, and one that is in `counted` not at all
const TIMES = [
  [/test result:.*?finished in ([\d.]+)(s)\b/g], // cargo test
  [/\bSummary \[\s*([\d.]+)(s)\]/g], // cargo nextest
  [/\bDuration\s+([\d.]+)(ms|s|m)\b(?:.*?\btests ([\d.]+)(ms|s|m)\b)?.*/g], // vitest: the whole, and the tests of all its workers
  [/\b\d+ passed \(([\d.]+)(ms|s|m|h)\)/g], // playwright
  [/Tests run:.*?Time elapsed: ([\d.]+) (s)\b.*/g], // maven, per class
  [/\bduration_ms ([\d.]+)()$/gm], // node --test: its last line is the whole
  [/=+ .*?\b(?:passed|failed)\b.*? in ([\d.]+)(s)\b.*/g], // pytest
  [/Total Test time \(real\) =\s+([\d.]+) (s)ec/g], // ctest
];
const UNIT = { ms: 1, s: 1000, m: 60e3, h: 3600e3, '': 1 };
export function testMs(output, counted = '') {
  const text = String(output ?? '').replace(/\x1b\[[\d;]*m/g, '');
  let sum = 0, any = false;
  for (const [rx] of TIMES) {
    let found = [...text.matchAll(rx)];
    if (rx.source.includes('duration_ms')) found = found.filter((m) => /^(?:ℹ|#) /.test(text.slice(text.lastIndexOf('\n', m.index) + 1)));
    const seen = new Set();
    for (const m of found) {
      const ms = Math.min(m[1] * UNIT[m[2]], m[3] ? m[3] * UNIT[m[4]] : Infinity);
      if (counted.includes(m[0])) continue;
      any = true;
      if (ms >= 1000 && seen.has(m[0])) continue;
      seen.add(m[0]); sum += ms;
    }
  }
  return any ? Math.round(sum) : null;
}
// "## tests start <time>" and "## tests end <time> (started <time>)", which a project's test scripts print around their
// tests (the ticket workflow skill, "When the tests ran"): [[from, to]] within the command (t0 to t1); one of an older log
// that is shown again is none of it. The end line alone is enough (a cut output); a start without an end: they broke off
const MARK = /## tests (start|end) (\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d))(?: \(started (\d{4}-\d\d-\d\dT[\d:.]+(?:Z|[+-]\d\d:?\d\d))\))?/g;
const SKEW = 3000; // whole seconds, and the clock of a build Mac or a container
export function testMarks(output, t0, t1) {
  const time = (s) => Date.parse(s.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')), open = [], out = [];
  for (const [, kind, at, started] of String(output ?? '').matchAll(MARK)) {
    const t = time(at);
    if (!(t >= t0 - SKEW && t <= t1 + SKEW)) continue;
    if (kind === 'start') { open.push(t); continue; }
    const s = started ? time(started) : open.at(-1), i = open.lastIndexOf(s);
    if (i >= 0) open.splice(i, 1);
    if (s >= t0 - SKEW) out.push([s, t]);
  }
  return union([...out, ...open.map((s) => [s, t1])].map(([a, b]) => [Math.max(a, t0), Math.min(b, t1)]).filter(([a, b]) => b > a));
}
const tail = (file, max = 4 << 20) => { // the end of a file, '' without it
  try { const fd = fs.openSync(file, 'r'); try { const size = fs.fstatSync(fd).size, b = Buffer.alloc(Math.min(size, max)); fs.readSync(fd, b, 0, b.length, size - b.length); return b.toString('utf8'); } finally { fs.closeSync(fd); } } catch { return ''; }
};

// what a sub-agent reviews, from its short description and its prompt: { cmd, change }, or null for one that does other work
const REVIEWS = [
  ['Acceptance check', /\bacceptance\b|^re-?check\b.*\bgaps?\b/i, /^You check whether\b.*\bis done\b/],
  ['Findings validation', /\bvalidat\w*\b.*\b(?:findings?|review)\b|\bfindings?\b.*\bvalidat/i, /^Validate (?:the )?(?:review )?findings?\b/],
  ['Long-term check', /\blong-?term\b/i, /takes the code in a direction\b/],
  ['Security review', /\bsecurity (?:review|check)\b/i, /^Do a (?:defensive )?security review\b/],
  ['Diff review', /\breview\b/i, /^Review (?:the|a part of the) (?:staged )?diff\b/],
];
export function reviewOf(description, prompt) {
  const d = String(description ?? '').trim(), p = String(prompt ?? '').trim();
  // works on what a review found, or on the docs
  if (/^(?:fix|implement|docs?|update|write|apply)\b/i.test(d) || /^(?:fix|implement|apply|docs?|update)\b|^OpenSpec change `[^`]+` is implemented\b/i.test(p)) return null;
  const cmd = (REVIEWS.find(([, rx]) => rx.test(d)) ?? REVIEWS.find(([, , rx]) => rx.test(p)))?.[0];
  if (!cmd) return null;
  const change = p.match(/\bchange `([\w.-]+)`/)?.[1] ?? p.match(/\bopenspec\/changes\/(?!archive\b)([\w.-]*\w)/)?.[1];
  return { cmd, ...(change ? { change } : {}) };
}

const union = (list) => { const out = []; for (const [a, b] of [...list].sort((x, y) => x[0] - y[0])) { const l = out.at(-1); if (l && a <= l[1]) l[1] = Math.max(l[1], b); else out.push([a, b]); } return out; };
// acts: [kind, from, to, test command]; about: a sub-agent's description, until its prompt was read; agent: what it is then
export const newFile = (about) => ({ off: 0, last: null, open: {}, bg: {}, acts: [], ...(about == null ? {} : { about }) });
const add = (f, kind, a, b, cmd) => {
  if (!(b > a) || b - a > MAX) return;
  const l = f.acts.at(-1);
  if (l && l[0] === kind && l[3] === cmd && a >= l[1] && a <= l[2] + 500) l[2] = Math.max(l[2], b); else f.acts.push(cmd ? [kind, a, b, cmd] : [kind, a, b]);
};
// the test command of a finished shell command, by its name, its output or the proxy's list (ends), else null. The line
// "Totals: 27 passed, 0 failed (27 items)" is none: openspec validate prints it
const testOf = (o, output, t, ends) => o.cmd ?? (RESULT.test(output.replace(/\x1b\[[\d;]*m/g, '').replace(/^.*\bTotals: .*$/gm, '')) || ends.some((e) => e > o.t0 && e <= t + 1000) ? 'tests in a script' : null);
// one line of a record; ends: when runs of tools/run-tests.sh ended
export function feed(f, line, ends = []) {
  if (!line.includes('"timestamp"')) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  const t = Date.parse(m.timestamp), c = m.message?.content;
  if (!t) return;
  if (f.about != null) { // a sub-agent's record starts with copies of its session's messages: its own begins with its prompt
    if (m.type !== 'user') return;
    f.agent = reviewOf(f.about, typeof c === 'string' ? c : (Array.isArray(c) ? c : []).map((b) => b.text ?? '').join('\n')) ?? {};
    delete f.about;
  }
  const done = (text) => {
    for (const [, id] of String(text ?? '').matchAll(/<task-id>([^<]+)</g)) {
      const o = f.bg[id]; if (!o) continue;
      const cmd = testOf(o, tail(String(text).match(/<output-file>([^<\\]+\.output)</)?.[1] ?? ''), t, ends);
      if (cmd && o.to > o.t0) add(f, 'test', o.t0, o.to, cmd); // it began in front
      add(f, cmd ? 'bgtest' : 'bgtool', o.t0, t, cmd); delete f.bg[id];
    }
  };
  if (m.type === 'attachment') { if (m.attachment?.type === 'queued_command') { done(JSON.stringify(m.attachment)); f.last = t; } return; }
  if (m.type === 'assistant') {
    if (f.last && t - f.last < ANSWER_MAX) add(f, 'model', f.last, t);
    for (const b of Array.isArray(c) ? c : []) if (b.type === 'tool_use') {
      const cmd = b.name === 'Bash' ? testIn(b.input?.command) : null;
      f.open[b.id] = { t0: t, ...(b.name === 'Bash' ? { sh: Number(b.input?.timeout) || SHELL_TIMEOUT } : {}), ...(cmd ? { cmd } : {}), ...(ASKS.has(b.name) ? { kind: 'user' } : WAITS.has(b.name) ? { kind: 'wait' } : !cmd && b.name === 'Bash' && /^\s*(?:sleep|until|while)\b/.test(b.input?.command ?? '') ? { kind: 'bgtool' } : {}) }; // one that only waits is what it waits for
    }
    f.last = t;
  } else if (m.type === 'user') {
    if (typeof c === 'string') done(c);
    for (const b of Array.isArray(c) ? c : []) {
      if (b.type === 'text') done(b.text);
      const o = b.type === 'tool_result' && f.open[b.tool_use_id];
      if (!o) continue;
      delete f.open[b.tool_use_id];
      if (o.kind === 'wait') continue;
      const out = typeof b.content === 'string' ? b.content : (b.content ?? []).map((x) => x.text ?? '').join('\n');
      const id = o.sh && out.match(/background\b[^"]{0,40}?\bID: ([\w-]+)/)?.[1], cmd = o.sh ? testOf(o, out, t, ends) : null;
      const to = o.sh && t - o.t0 > Math.max(SHELL_MAX, o.sh) + 30e3 ? o.t0 + o.sh : t;
      add(f, o.kind ?? (cmd ? 'test' : 'tool'), o.t0, to, cmd ?? undefined);
      if (id) f.bg[id] = { ...o, to };
    }
    f.last = t;
  }
}

// What the sessions of one folder did, in pieces that do not overlap. What the session does itself comes first; only when it
// waits, it is what it waits for: a question to the user, tests in the background, a review, another sub-agent, other commands
const ORDER = ['test', 'tool', 'model', 'user', 'bgtest', 'review', 'agent', 'bgtool'], SHOWN = { bgtest: 'test', bgtool: 'tool' };
export function split(acts) {
  const at = [], n = ORDER.map(() => 0), out = [];
  for (const [k, a, b] of acts) { const i = ORDER.indexOf(k); at.push([a, i, 1], [b, i, -1]); }
  at.sort((x, y) => x[0] - y[0]);
  let from = null;
  for (const [t, i, d] of at) {
    const on = ORDER[n.findIndex((x) => x > 0)];
    if (on && t > from) { const k = SHOWN[on] ?? on, l = out.at(-1); if (l?.k === k && l.t1 === from) l.t1 = t; else out.push({ k, t0: from, t1: t }); }
    n[i] += d; from = t;
  }
  return out;
}
// what a record says, a sub-agent's as one kind
const actsOf = (f) => (f.agent ? union(f.acts.map(([, a, b]) => [a, b])).map(([a, b]) => [f.agent.cmd ? 'review' : 'agent', a, b]) : f.acts);
// parts: split; runs: the tests, reviews and other sub-agents, each as long as it ran, also beside other work
export function sessionActivity(files) {
  const runs = [];
  for (const f of files) for (const [k, t0, t1, cmd] of actsOf(f)) {
    if (f.agent) runs.push({ k, t0, t1, ...f.agent }); else if (cmd) runs.push({ k: 'test', t0, t1, cmd });
  }
  return { parts: split(files.flatMap(actsOf)), runs };
}

// ---------------------------------------------------------------- the worker: reads what is new
const readNew = (file, f, ends) => {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(8 << 20), utf8 = new StringDecoder('utf8');
    let rest = '', pos = f.off, whole = f.off;
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, pos)) > 0;) {
      const at = buf.subarray(0, n).lastIndexOf(10);
      if (at >= 0) whole = pos + at + 1; // a line that is not finished yet is read again the next time
      pos += n;
      const ls = (rest + utf8.write(buf.subarray(0, n))).split('\n'); rest = ls.pop();
      for (const l of ls) feed(f, l, ends);
    }
    f.off = whole;
  } finally { fs.closeSync(fd); }
};
// the short description of a sub-agent, in a file beside its record
const aboutOf = (file) => { try { return String(JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')).description ?? ''); } catch { return ''; } };
// dirs: [{ dir, wt }], the folders with the records of the project (wt: '') and of its worktrees; runsFile: the list of
// tools/run-tests.sh (test-runs.tsv), one line per run that starts with its end
export function collect(dirs, cacheFile, runsFile) {
  let ends = []; try { ends = fs.readFileSync(runsFile, 'utf8').split('\n').map((l) => Date.parse(l.split('\t')[0])).filter(Boolean); } catch { /* no such tests */ }
  let all = {};
  // of another version: a record that is deleted can't be read anew; its tests and reviews are kept (up to version 6)
  try {
    const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    if (c.version === VERSION) all = c.files;
    else for (const [k, f] of Object.entries(c.files ?? {})) if (!fs.existsSync(k)) all[k] = { ...newFile(), sid: f.sid, wt: f.wt, ...(f.review ? { agent: f.review } : {}), acts: f.review ? (f.spans ?? []).map(([a, b]) => ['model', a, b]) : (f.runs ?? []).filter((r) => r.timed !== false).map((r) => ['test', r.t0, r.t1, r.cmd]) };
  } catch { /* the first time */ }
  let changed = false;
  for (const { dir, wt } of dirs) {
    let names = []; try { names = fs.readdirSync(dir, { recursive: true }); } catch { continue; }
    for (const n of names) {
      const m = String(n).match(/^([0-9a-f-]{36})(?:\.jsonl$|[\\/]subagents[\\/].*\.jsonl$)/);
      if (!m) continue;
      const file = path.join(dir, n), size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      let f = all[file];
      if (f && size === f.off) continue;
      if (!f || size < f.off) f = all[file] = { ...newFile(/[\\/]subagents[\\/]/.test(n) ? aboutOf(file) : null), sid: m[1], wt };
      const off = f.off;
      try { readNew(file, f, ends); } catch { continue; } // gone meanwhile
      changed ||= f.off !== off;
    }
  }
  if (changed) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(`${cacheFile}.tmp`, JSON.stringify({ version: VERSION, files: all })); fs.renameSync(`${cacheFile}.tmp`, cacheFile);
  }
  const by = new Map(), out = { parts: [], runs: [] };
  for (const f of Object.values(all)) by.set(f.wt, [...(by.get(f.wt) ?? []), f]);
  for (const [wt, fs_] of by) for (const [k, list] of Object.entries(sessionActivity(fs_))) for (const x of list) out[k].push(wt ? { ...x, wt } : x);
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.t0 - b.t0);
  return out;
}
if (!isMainThread && workerData?.testruns) parentPort.postMessage(collect(workerData.dirs, workerData.cacheFile, workerData.runsFile));

// ---------------------------------------------------------------- the server's side
const logs = new Map(); // log -> when its tests ran
// the same for the finished full gates of the local CI, from their logs: { <run>: [[from, to]] }
export function gateTests(runs) {
  const out = {};
  for (const r of runs ?? []) {
    if (!r.t1 || !r.log) continue;
    const k = `${r.log} ${r.t1}`;
    if (!logs.has(k)) { const text = tail(r.log), marks = testMarks(text, r.t0, r.t1), ms = marks.length ? 0 : testMs(text); logs.set(k, ms ? [[Math.max(r.t0, r.t1 - ms), r.t1]] : marks); }
    if (logs.get(k).length) out[r.id] = logs.get(k);
  }
  return out;
}
const known = new Map(); // cache file -> { data, at, reading }
let queue = Promise.resolve(); // one project after the other
// what is known now; reading: more is on its way (ask again)
export function activity(dirs, cacheFile, runsFile, every = 60e3) {
  const k = known.get(cacheFile) ?? known.set(cacheFile, { data: null, at: 0, reading: false, error: null }).get(cacheFile);
  if (!k.reading && Date.now() - k.at > every) {
    k.reading = true;
    queue = queue.then(() => new Promise((resolve) => {
      const w = new Worker(new URL(import.meta.url), { workerData: { testruns: true, dirs, cacheFile, runsFile } });
      w.once('message', (d) => { k.data = d; k.error = null; });
      w.once('error', (e) => { k.error = e.message; });
      w.once('exit', () => { k.at = Date.now(); k.reading = false; resolve(); });
    }));
  }
  return { parts: k.data?.parts ?? [], runs: k.data?.runs ?? [], reading: k.reading, error: k.error };
}
