// When tests ran in a project's Claude Code sessions, and whether the work went on meanwhile: read from the session
// records (transcripts), for the chart "Cycle time per change". A command counts as tests by its name (TEST); its time is
// what the lines of its script say (testMarks), else what the test runners say their tests took (testMs), without building,
// linting and what else the command does. A command with those lines counts as tests whatever its name is. Output that goes to a file (> log) is read there. While one runs, its session works if the model answers, another tool runs, or one of its sub-agents does either; else the work
// waits for it. The records can be large (gigabytes), so a worker thread reads them, only what is new since the last
// time; what was found is kept in the state folder, also once Claude Code has deleted the records.
// The same for the sub-agents that review (reviewOf): the time each was at work, and the change its prompt names.
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

const VERSION = 6; // of the kept state: another one is read anew
// a script or program of a JavaScript project, after the runner's own options
const JS = '(?:pnpm|np[mx]|yarn|bunx?)(?: -\\S+(?: (?!run |exec |test|e2e)[^-\\s]\\S*)?)*(?: run| exec)?(?: -\\S+)*';
const TEST = new RegExp('^(?:' + [
  'cargo(?: \\+\\S+)? (?:test|nextest|llvm-cov|mutants)', `${JS} (?:(?:ng )?(?:\\w+:)?(?:test|e2e)(?::[\\w:-]+)?|vitest|jest|playwright test)(?= |$)`, '(?:ng|go|dotnet|swift|deno|bun) test',
  '(?:vitest|jest|pytest|ctest|phpunit|rspec)\\b', 'playwright test', 'python[\\d.]* -m (?:pytest|unittest)', 'node\\b.*? --test\\b',
  '\\S*mvnw?\\b.*?\\b(?:test|verify)\\b', '\\S*gradlew?\\b.*?\\b(?:test|check)\\b', 'make\\b.*?\\b(?:test|check)\\b',
  '(?:(?:ba|z)?sh )?\\S*(?:verify|run-tests?|/tests?)\\.sh\\b',
].join('|') + ')');
// tools that only wait, for a sub-agent (its own record says what it does), the user or a background command
const WAITS = new Set(['Agent', 'Task', 'AskUserQuestion', 'ExitPlanMode', 'TaskOutput', 'BashOutput', 'Monitor']);
const MIN = 5000; // shorter test runs, and shorter bits of work beside one, are left out
const MAX = 4 * 3600e3; // longer: its session was closed meanwhile, and nobody knows when it ended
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
// the files a shell command writes its output to (> file, tee file), as absolute paths; what is not known is left out
export function logsOf(command, cwd = '') {
  const text = noHereDocs(command), vars = { PWD: cwd }, out = new Set();
  const value = (s) => { const v = s.replace(/^(['"])(.*)\1$/, '$2').replace(/\$(?:\{(\w+)\}|(\w+))/g, (all, a, b) => vars[a ?? b] ?? all); return /[$`*]/.test(v) ? null : v; };
  const word = `("[^"\\n]*"|'[^'\\n]*'|[^\\s;|&()<>"']+)`;
  for (const [, name, val, dir, to, tee] of text.matchAll(new RegExp(`(?:(?<=^|[\\s;(])(\\w+)=${word})|(?:(?<=^|[\\s;(])cd ${word})|(?:(?<![<>=-])>{1,2}\\s*${word})|(?:\\btee (?:-a )?${word})`, 'g'))) {
    const v = value(val ?? dir ?? to ?? tee);
    if (name) { if (v == null) delete vars[name]; else vars[name] = v; }
    else if (v && dir) vars.PWD = path.resolve(vars.PWD || '/', v);
    else if (v && !v.startsWith('/dev/') && (path.isAbsolute(v) || vars.PWD)) out.add(path.resolve(vars.PWD || '/', v));
  }
  return [...out].slice(0, 20);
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

export const newFile = () => ({ off: 0, last: null, open: {}, bg: {}, runs: [], busy: [] });
const addBusy = (f, a, b) => {
  if (!(b > a)) return;
  const l = f.busy.at(-1);
  if (l && a <= l[1] + 1000 && a >= l[0]) l[1] = Math.max(l[1], b); else f.busy.push([a, b]);
};
// the tests come last in a command (first it builds), so their time is its last part; timed: false when it is unknown
const ended = (f, r, t, output) => {
  if (t - r.t0 > MAX) return;
  const cmd = r.cmd ?? r.name, own = []; // the logs it wrote: their last change is when their tests ended
  if (r.logs && t - r.t0 >= MIN) for (const log of r.logs) {
    const st = fs.statSync(log, { throwIfNoEntry: false });
    // not one that was written again since then
    if (st?.isFile() && st.mtimeMs >= r.t0 && st.mtimeMs <= t + SKEW) own.push({ end: Math.min(st.mtimeMs, t), text: tail(log) });
  }
  const marks = union([output, ...own.map((l) => l.text)].flatMap((x) => testMarks(x, r.t0, t)));
  if (marks.length) { f.runs.push(...marks.map(([a, b], i) => ({ id: `${r.id}#${i}`, t0: a, t1: b, cmd }))); return true; }
  if (!r.cmd || t - r.t0 < MIN) return;
  let counted = '', found = 0;
  for (const l of own.sort((a, b) => a.end - b.end)) {
    const ms = testMs(l.text, counted);
    if (ms) f.runs.push({ id: `${r.id}>${found++}`, t0: Math.round(Math.max(r.t0, l.end - ms)), t1: Math.round(l.end), cmd });
    counted += `${l.text}\n`;
  }
  const ms = testMs(output, counted);
  if (found ? !ms : ms === 0) return;
  f.runs.push({ id: r.id, t0: ms == null ? r.t0 : Math.max(r.t0, t - ms), t1: t, cmd, ...(ms == null ? { timed: false } : {}) });
};
// one line of a record
export function feed(f, line) {
  if (!line.includes('"timestamp"')) return;
  let m; try { m = JSON.parse(line); } catch { return; }
  const t = Date.parse(m.timestamp), c = m.message?.content;
  if (!t) return;
  if (f.about != null && m.type === 'user') { // the first message of a sub-agent is its prompt
    const review = reviewOf(f.about, typeof c === 'string' ? c : (Array.isArray(c) ? c : []).map((b) => b.text ?? '').join('\n'));
    delete f.about;
    if (review) Object.assign(f, { review, spans: [] });
  }
  if (f.review) { // at work from record to record; a longer gap is a pause (the computer slept, or it was asked again later)
    const l = f.spans.at(-1);
    if (l && t >= l[0] && t - l[1] < ANSWER_MAX) l[1] = Math.max(l[1], t); else f.spans.push([t, t]);
  }
  const done = (text) => { for (const [, id] of String(text ?? '').matchAll(/<task-id>([^<]+)</g)) if (f.bg[id]) { ended(f, f.bg[id], t, tail(String(text).match(/<output-file>([^<\\]+\.output)</)?.[1] ?? '')); delete f.bg[id]; } };
  if (m.type === 'call-started') { f.last = t; return; }
  if (m.type === 'attachment') { if (m.attachment?.type === 'queued_command') { done(JSON.stringify(m.attachment)); f.last = t; } return; }
  if (m.type === 'assistant') {
    if (f.last && t - f.last < ANSWER_MAX) addBusy(f, f.last, t); // the model answered
    for (const b of Array.isArray(c) ? c : []) {
      if (b.type !== 'tool_use') continue;
      const cmd = b.name === 'Bash' ? testIn(b.input?.command) : null;
      const idle = WAITS.has(b.name) || (b.name === 'Bash' && /^\s*(?:sleep|until|while)\b/.test(b.input?.command ?? ''));
      const name = b.name === 'Bash' && !cmd ? String(b.input?.command ?? '').match(/[\w./-]+\.(?:sh|py|mjs|js)\b/)?.[0].slice(-60) ?? 'tests' : undefined;
      const logs = b.name === 'Bash' && />|\btee /.test(b.input?.command ?? '') ? logsOf(b.input.command, m.cwd) : [];
      f.open[b.id] = { t0: t, ...(logs.length ? { logs } : {}), ...(cmd ? { id: b.id, cmd } : { ...(name ? { id: b.id, name } : {}), ...(idle ? { idle } : {}) }) };
    }
    f.last = t;
  } else if (m.type === 'user') {
    if (typeof c === 'string') done(c);
    for (const b of Array.isArray(c) ? c : []) {
      if (b.type === 'text') done(b.text);
      const o = b.type === 'tool_result' && f.open[b.tool_use_id];
      if (!o) continue;
      delete f.open[b.tool_use_id];
      if (!o.id) { if (!o.idle) addBusy(f, o.t0, t); continue; } // no shell command
      const out = typeof b.content === 'string' ? b.content : (b.content ?? []).map((x) => x.text ?? '').join('\n');
      const id = out.match(/background\b[^"]{0,40}?\bID: ([\w-]+)/)?.[1];
      if (id) f.bg[id] = o;
      else if (ended(f, o, t, out) || o.cmd) continue;
      if (!o.cmd && !o.idle) addBusy(f, o.t0, t);
    }
    f.last = t;
  }
}

const union = (list) => { const out = []; for (const [a, b] of [...list].sort((x, y) => x[0] - y[0])) { const l = out.at(-1); if (l && a <= l[1]) l[1] = Math.max(l[1], b); else out.push([a, b]); } return out; };
// the files of one session (its own and its sub-agents') -> the time tests ran, in pieces: beside the work or not
export function sessionTests(files) {
  const byId = new Map(files.flatMap((f) => f.runs).map((r) => [r.id, r])), runs = [...byId.values()];
  const work = workOf(files);
  return { parts: split(runs.filter((r) => r.timed !== false).map((r) => [r.t0, r.t1]), work), runs: runs.map(({ id, ...r }) => r) };
}
const workOf = (files) => union(files.flatMap((f) => f.busy).map(([a, b]) => [a, b + 2000])).map(([a, b]) => [a, b - 2000]).filter(([a, b]) => b - a >= MIN);
// times -> in pieces, each beside the work or not; what overlaps counts once
function split(times, work) {
  const parts = [];
  for (const [a, b] of union(times)) {
    let at = a;
    const put = (to, beside) => { if (to > at) parts.push({ t0: at, t1: to, beside }); at = Math.max(at, to); };
    // the first and the last seconds overlap with the call itself and the answer to it
    for (const [x, y] of work) { const p = Math.max(x, a), q = Math.min(y, b); if (q - p < MIN) continue; put(p, false); put(q, true); }
    put(b, false);
  }
  return parts;
}
// the same for its review agents, per change: reviewers at the same time count once; the work is what the session and its
// other sub-agents do
export function sessionReviews(files) {
  const work = workOf(files.filter((f) => !f.review)), by = new Map(), out = { parts: [], runs: [] };
  for (const f of files) if (f.review) by.set(f.review.change, [...(by.get(f.review.change) ?? []), f]);
  for (const [change, fs_] of by) {
    const named = (x) => (change ? { ...x, change } : x);
    out.parts.push(...split(fs_.flatMap((f) => f.spans), work).map(named));
    for (const f of fs_) for (const [t0, t1] of f.spans) if (t1 > t0) out.runs.push(named({ t0, t1, cmd: f.review.cmd }));
  }
  return out;
}

// ---------------------------------------------------------------- the worker: reads what is new
const readNew = (file, f) => {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(8 << 20), utf8 = new StringDecoder('utf8');
    let rest = '', pos = f.off, whole = f.off;
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, pos)) > 0;) {
      const at = buf.subarray(0, n).lastIndexOf(10);
      if (at >= 0) whole = pos + at + 1; // a line that is not finished yet is read again the next time
      pos += n;
      const ls = (rest + utf8.write(buf.subarray(0, n))).split('\n'); rest = ls.pop();
      for (const l of ls) feed(f, l);
    }
    f.off = whole;
  } finally { fs.closeSync(fd); }
};
// the short description of a sub-agent, in a file beside its record
const aboutOf = (file) => { try { return String(JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')).description ?? ''); } catch { return ''; } };
// dirs: [{ dir, wt }], the folders with the records of the project (wt: '') and of its worktrees
export function collect(dirs, cacheFile) {
  let all = {}, old = {};
  // of another version: a record that is deleted can't be read anew, and a time whose log is deleted is kept, too
  try { const c = JSON.parse(fs.readFileSync(cacheFile, 'utf8')); if (c.version === VERSION) all = c.files; else { old = c.files ?? {}; for (const [k, f] of Object.entries(old)) if (!fs.existsSync(k)) all[k] = f; } } catch { /* the first time */ }
  let changed = false;
  for (const { dir, wt } of dirs) {
    let names = []; try { names = fs.readdirSync(dir, { recursive: true }); } catch { continue; }
    for (const n of names) {
      const m = String(n).match(/^([0-9a-f-]{36})(?:\.jsonl$|[\\/]subagents[\\/].*\.jsonl$)/);
      if (!m) continue;
      const file = path.join(dir, n), size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      let f = all[file];
      if (f && size === f.off) continue;
      if (!f || size < f.off) f = all[file] = { ...newFile(), sid: m[1], wt, ...(/[\\/]subagents[\\/]/.test(n) ? { about: aboutOf(file) } : {}) };
      const off = f.off;
      try { readNew(file, f); } catch { continue; } // gone meanwhile
      if (off === 0 && old[file]) { const was = new Map(old[file].runs.filter((r) => r.timed !== false).map((r) => [r.id, r])); f.runs = f.runs.map((r) => (r.timed === false && was.get(r.id)) || r); const ids = new Set(f.runs.map((r) => r.id)); f.runs.push(...[...was.values()].filter((r) => r.id.includes('>') && !ids.has(r.id))); }
      changed ||= f.off !== off;
    }
  }
  if (changed) {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(`${cacheFile}.tmp`, JSON.stringify({ version: VERSION, files: all })); fs.renameSync(`${cacheFile}.tmp`, cacheFile);
  }
  const by = new Map();
  for (const f of Object.values(all)) { const k = `${f.wt}/${f.sid}`; by.set(k, [...(by.get(k) ?? []), f]); }
  const out = { parts: [], runs: [], reviews: [], reviewers: [] };
  for (const fs_ of by.values()) {
    const s = sessionTests(fs_), r = sessionReviews(fs_), wt = fs_[0].wt;
    for (const [k, list] of [['parts', s.parts], ['runs', s.runs], ['reviews', r.parts], ['reviewers', r.runs]]) out[k].push(...list.map((x) => (wt ? { ...x, wt } : x)));
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => a.t0 - b.t0);
  return out;
}
if (!isMainThread && workerData?.testruns) parentPort.postMessage(collect(workerData.dirs, workerData.cacheFile));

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
export function tests(dirs, cacheFile, every = 60e3) {
  const k = known.get(cacheFile) ?? known.set(cacheFile, { data: null, at: 0, reading: false, error: null }).get(cacheFile);
  if (!k.reading && Date.now() - k.at > every) {
    k.reading = true;
    queue = queue.then(() => new Promise((resolve) => {
      const w = new Worker(new URL(import.meta.url), { workerData: { testruns: true, dirs, cacheFile } });
      w.once('message', (d) => { k.data = d; k.error = null; });
      w.once('error', (e) => { k.error = e.message; });
      w.once('exit', () => { k.at = Date.now(); k.reading = false; resolve(); });
    }));
  }
  return { parts: k.data?.parts ?? [], runs: k.data?.runs ?? [], reviews: k.data?.reviews ?? [], reviewers: k.data?.reviewers ?? [], reading: k.reading, error: k.error };
}
