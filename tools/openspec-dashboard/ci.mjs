// SPDX-License-Identifier: Apache-2.0
//
// Local CI: the full quality gate runs on the branch local-ci, not before the review. An approved milestone is merged
// into local-ci (review.mjs); every revision that arrives there gets its own run, one after the other, in a worktree
// of its own (<project>.worktrees/local-ci-<slot>, detached), so the sessions go on with the next milestone meanwhile.
// A run checks first that everything compiles (the precheck), then runs the full gate. Green: exactly that revision
// goes into main (fast-forward; a merge commit when main moved on its own). Red: the revisions after it are held, the
// failure is written down for a fix milestone (from local-ci's tip, in a worktree of its own), and once the fix is on
// local-ci one run checks everything together; the held revisions are covered by it.
//
// The same failure twice costs no second run and no second follow-up: every red run gets a signature (its failure
// lines, normalised), a later run that contains a red revision is held before it starts, and one that runs already
// (in parallel, on a second runner) is stopped as soon as it shows a failure that is known; a red run whose failures
// are all known is linked to the open follow-up instead of getting its own.
//
// Runners: here (the default), or a build Mac of offload.mjs (the toggle "remote"); when remote is on and no build Mac
// answers, the run falls back to here and the board shows a warning, so the workflow never waits for a machine.
//
// Configuration, versioned, in openspec/config.yaml (OpenSpec ignores the key):
//   localCi:
//     precheck: cargo build --workspace && pnpm --dir desktop build   # optional: compiles everything, fast
//     gate: tools/verify.sh --full                                     # the full gate
//     requires: cargo pnpm podman                                      # optional: what a remote runner must have
//     parallel: false                                                  # optional: two runs at once (with a remote)
//     timeoutMin: 180                                                  # optional
// The queue, the runs and the toggle live in <git common dir>/openspec-dashboard/ci.json (not versioned), the logs and
// failure reports in <git common dir>/openspec-dashboard/ci/. Several dashboards can show one repository: only one of
// them runs its gates (the owner, ci.owner); the others hand over what happens on their board through ci.json.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export const BRANCH = 'local-ci';
const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'core.quotePath=false', '--no-pager'];
const GIT_ENV = { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' };
const SHA = /^[0-9a-f]{40,64}$/;
const MS_ID = /^M\d+[a-z]?(?:\.\d+)?$/;
const KEEP_RUNS = 60;

function git(root, args, { input = null, env = null, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn('git', ['-C', root, ...GIT_SAFE, ...args], { env: { ...GIT_ENV, ...(env ?? {}) }, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] }); } catch (e) { return resolve({ code: -1, out: '', err: e.message }); }
    const out = [], err = [];
    const timer = setTimeout(() => child.kill('SIGKILL'), timeout);
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: '', err: e.message }); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code: code ?? -1, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8').trim() || (code == null ? `git was stopped (${signal})` : '') }); });
    if (input != null) child.stdin.end(input);
  });
}
const httpError = (status, message) => Object.assign(new Error(message), { status });
// a question to git: one that was stopped (the timeout, a signal) or did not start said nothing, neither yes nor no
const noAnswer = (err) => Object.assign(httpError(503, `Git did not answer: ${err}`), { noAnswer: true });
const ask = async (root, args, opts) => { const r = await git(root, args, opts); if (r.code === -1) throw noAnswer(r.err); return r; };
const isAncestor = async (root, a, b) => a === b || (await ask(root, ['merge-base', '--is-ancestor', a, b])).code === 0;
const revOf = async (root, ref) => { const r = await ask(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]); return r.code === 0 ? r.out.trim() : null; };
export async function mainBranch(root) {
  for (const b of ['main', 'master']) if (await revOf(root, `refs/heads/${b}`)) return b;
  return null;
}
async function commonDir(root) {
  const r = await ask(root, ['rev-parse', '--git-common-dir']), d = r.out.trim();
  if (r.code) throw httpError(409, 'Not a git repository.');
  if (!d) throw noAnswer('no output'); // never the project's folder
  return path.resolve(root, d);
}

// ---------------------------------------------------------------- the configuration (openspec/config.yaml)
// a flat block: "localCi:" and indented "key: value" lines below it (no YAML library: the dashboard has no dependencies);
// a value may go on in the lines below that are indented more, also as a block (| keeps the lines, > joins them)
export function config(root) {
  try { return parseConfig(fs.readFileSync(path.join(root, 'openspec', 'config.yaml'), 'utf8')); } catch { return null; }
}
// the project's own cleanup ("cleanup:" with run and timeoutMin), with or without local CI
export function cleanupConfig(root) {
  let out = null;
  try { out = parseBlock(fs.readFileSync(path.join(root, 'openspec', 'config.yaml'), 'utf8'), 'cleanup'); } catch { /* none */ }
  return out?.run ? { run: out.run.includes('\n') ? `set -e\n${out.run}` : out.run, timeoutMin: Math.max(1, Math.min(120, Number(out.timeoutMin) || 10)) } : null;
}
// "warnGb" there: how much a milestone may leave behind before the dashboard warns (disk.mjs)
export function warnGb(root) {
  try { return Number(parseBlock(fs.readFileSync(path.join(root, 'openspec', 'config.yaml'), 'utf8'), 'cleanup')?.warnGb) || 10; } catch { return 10; }
}
// runs it in dir, a checkout nothing works in now. where (OPENSPEC_CLEANUP): local-ci (after a run, in its worktree),
// project (after an approval), worktree (before a finished one is removed). It never changes a result: → its exit code.
// On a build Mac it is part of the run's script there (stepScript), also as local-ci
export async function cleanup(root, dir, where, write = () => {}, entry = {}, env = {}) {
  const cfg = cleanupConfig(root);
  if (!cfg) return null;
  const free = () => { try { const s = fs.statfsSync(dir); return s.bavail * s.bsize; } catch { return 0; } };
  const before = free();
  write(`\n# ── cleanup (${where}): ${cfg.run}\n`);
  const code = await shell(cfg.run, dir, write, entry, cfg.timeoutMin * 60e3, { ...env, OPENSPEC_CLEANUP: where });
  write(`# ── cleanup exit ${code} · ${Math.max(0, (free() - before) / 1e9).toFixed(1)} GB freed\n`);
  return code;
}
function parseBlock(txt, name) {
  const lines = txt.split('\n');
  const at = lines.findIndex((l) => new RegExp(`^${name}:\\s*(#.*)?$`).test(l));
  if (at < 0) return null;
  const out = {}, uncomment = (s) => s.replace(/(^|\s+)#.*$/, '');
  for (let i = at + 1; i < lines.length; i++) {
    const l = lines[i];
    if (!l.trim() || /^\s+#/.test(l)) continue;
    if (!/^\s/.test(l)) break;
    const m = l.match(/^\s+([A-Za-z]+):(?:\s+(.*?))?\s*$/);
    if (!m) continue;
    let v = m[2] ?? '';
    const deep = (s) => s.search(/\S/), more = []; // the lines below that belong to this value
    while (i + 1 < lines.length && (!lines[i + 1].trim() || deep(lines[i + 1]) > deep(l))) more.push(lines[++i].trimEnd());
    const block = uncomment(v).match(/^([|>])[+-]?\d?[+-]?$/)?.[1];
    if (block) {
      const cut = Math.min(...more.filter(Boolean).map(deep)), text = more.map((x) => x.slice(cut)).join('\n').trim();
      out[m[1]] = block === '|' ? text : text.replace(/\n+/g, (n) => (n.length > 1 ? n.slice(1) : ' '));
      continue;
    }
    const sq = v.match(/^'((?:[^']|'')*)'\s*(?:\s#.*)?$/), dq = v.match(/^"((?:[^"\\]|\\.)*)"\s*(?:\s#.*)?$/);
    if (sq) v = sq[1].replace(/''/g, "'");
    else if (dq) v = dq[1].replace(/\\(["\\/])/g, '$1');
    else v = [v, ...more.map((x) => x.trim())].map(uncomment).filter(Boolean).join(' ');
    out[m[1]] = v;
  }
  return out;
}
function parseConfig(txt) {
  const out = parseBlock(txt, 'localCi');
  if (!out?.gate) return null;
  // several lines: the first one that fails ends it (else only the last one would count)
  for (const k of ['gate', 'precheck']) if (out[k]?.includes('\n')) out[k] = `set -e\n${out[k]}`;
  return {
    gate: out.gate,
    precheck: out.precheck || null,
    requires: (out.requires ?? '').split(/[\s,]+/).filter((x) => /^\w[\w.+-]{0,39}$/.test(x)),
    parallel: /^(true|yes|on)$/i.test(out.parallel ?? ''),
    timeoutMin: Math.max(5, Math.min(24 * 60, Number(out.timeoutMin) || 180)),
  };
}

// ---------------------------------------------------------------- state (<git common dir>/openspec-dashboard/ci.json)
async function files(root) {
  const d = path.join(await commonDir(root), 'openspec-dashboard');
  return { dir: d, state: path.join(d, 'ci.json'), logs: path.join(d, 'ci') };
}
export async function loadState(root) {
  const f = (await files(root)).state; // what cannot be read is no empty state: the next save would write that over it
  const text = await fsp.readFile(f, 'utf8').catch((e) => { if (e.code !== 'ENOENT') throw e; return ''; });
  try {
    const s = JSON.parse(text);
    if (s && Array.isArray(s.runs)) return { remote: false, nextId: 1, fixes: {}, ...s };
  } catch { /* new */ }
  return { remote: false, nextId: 1, runs: [], fixes: {} };
}
async function saveState(root, s) {
  const f = (await files(root)).state;
  await fsp.mkdir(path.dirname(f), { recursive: true });
  // the newest runs stay; older finished ones go (their logs too)
  const done = s.runs.filter((r) => ['green', 'red', 'superseded', 'stopped'].includes(r.state));
  for (const r of done.slice(0, Math.max(0, done.length - KEEP_RUNS))) {
    if (r.log) await fsp.rm(r.log, { force: true }).catch(() => {});
    if (r.report) await fsp.rm(r.report, { force: true }).catch(() => {});
    s.runs.splice(s.runs.indexOf(r), 1);
  }
  const tmp = `${f}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(s, null, 1));
  await fsp.rename(tmp, f);
}

// ---------------------------------------------------------------- locks (two dashboards on one repository)
// a process is known by its pid and its start: a pid alone is given to another process after a while, or a reboot
export function procStart(pid) {
  try { return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null; } catch { return null; }
}
const instances = new Set(); // the schedulers of this process
let instSeq = 0, myStart;
function holderAlive(txt) {
  let h; try { h = JSON.parse(txt); } catch { return false; }
  if (h.pid === process.pid && h.start === myStart) return instances.has(h.inst);
  try { process.kill(h.pid, 0); } catch (e) { if (e.code === 'ESRCH') return false; }
  const start = procStart(h.pid);
  return !start || !h.start || start === h.start; // ps says nothing: better wait than take it away
}
// a lock file with its holder in it, there at once and complete (link); one whose holder is gone is taken over
function takeLock(file, me) {
  const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
  if (read(file) === me.text) return true;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${me.inst}.tmp`, aside = `${file}.${process.pid}.${me.inst}.old`;
  fs.writeFileSync(tmp, me.text);
  try {
    for (let i = 0; i < 3; i++) {
      try { fs.linkSync(tmp, file); return true; } catch (e) { if (e.code !== 'EEXIST') throw e; }
      const held = read(file);
      if (held == null) continue;
      if (holderAlive(held)) return false;
      try { fs.renameSync(file, aside); } catch { continue; }
      if (read(aside) !== held) { try { fs.linkSync(aside, file); } catch { /* taken again already */ } } // someone was faster
      fs.rmSync(aside, { force: true });
    }
    return false;
  } finally { fs.rmSync(tmp, { force: true }); }
}
function dropLock(file, me) { try { if (fs.readFileSync(file, 'utf8') === me.text) fs.unlinkSync(file); } catch { /* gone */ } }
// a gate that a dashboard left behind: its process group ends before the next run takes the worktree
async function endGroup(pid, start) {
  if (!pid || !start || procStart(pid) !== start) return; // gone, or the pid is another process's now
  const kill = (sig) => { try { process.kill(-pid, sig); return true; } catch { return false; } };
  kill('SIGTERM');
  for (let i = 0; i < 50 && kill(0); i++) await new Promise((r) => setTimeout(r, 100));
  kill('SIGKILL');
}

// is this milestone the fix of a red run that no green run has resolved yet (from status())? For its session's button;
// a dismissed run still counts: its fix may be worked on all the same
export function fixOpen(status, milestone) {
  const run = status?.runs?.find((r) => r.id === status.fixes?.[milestone]);
  return !!run && !run.resolvedBy;
}
// it was red itself and has a fix of its own by now: that one goes on
export const fixOver = (status, milestone) => !!status?.runs?.some((r) => r.state === 'red' && r.fix && r.fix !== milestone && r.milestones?.includes(milestone));

// the full gates running right now, for the project's card on the overview (from status())
export const gatesRunning = (status) => (status?.runs ?? []).filter((r) => r.state === 'running')
  .map((r) => ({ id: r.id, milestones: r.milestones ?? [], phase: r.phase ?? null, t0: r.t0 ?? null, runner: r.runner ?? null, host: r.host ?? null, progress: r.progress ?? null, quiet: r.quiet ?? 0, lastMs: r.lastMs ?? null }));

// how far a running gate is (0-99 %): how much of the last green run's output it has printed already. Works for any
// command; the order does not matter (parallel steps), nor do numbers (test counters, times, ports)
const lineCounts = (text) => { const m = new Map(); for (const l of text.split('\n')) { const n = normalise(l).replace(/\d+/g, '0'); if (n && !n.startsWith('#')) m.set(n, (m.get(n) ?? 0) + 1); } return m; };
export function progressOf(text, reference) {
  const now = lineCounts(text); let seen = 0, all = 0;
  for (const [l, n] of lineCounts(reference)) { all += n; seen += Math.min(n, now.get(l) ?? 0); }
  return all ? Math.min(99, Math.floor((seen / all) * 100)) : null;
}

// ---------------------------------------------------------------- the test proxy
// tools/run-tests.sh in a project (the ticket workflow skill's references/run-tests.sh): its lines "## tests …" are all
// the dashboard has to know of the project's test script
// how long a running gate has printed nothing, in seconds (0: less than a minute): as the proxy says in its last line,
// else since the log was written last
export function quietOf(text, mtimeMs, now = Date.now()) {
  const last = text.trimEnd().split('\n').at(-1).match(/^## tests quiet (\d+)s$/);
  const s = (last ? Number(last[1]) : 0) + Math.max(0, (now - mtimeMs) / 1000);
  return s >= 60 ? Math.round(s) : 0;
}
export const proxied = (gate) => { const m = String(gate ?? '').match(/(\S*run-tests\.sh)\b[^\n]*?\s--\s+(\S[^\n]*)/); return m ? { proxy: m[1].replace(/^\.\//, ''), command: m[2].trim() } : null; };
const versionOf = (text) => Number(String(text).match(/^# run-tests (\d+)\b/m)?.[1]) || null;
let shipped;
const shippedVersion = () => { if (shipped === undefined) try { shipped = versionOf(fs.readFileSync(new URL('../../skills/openspec-ticket-workflow/references/run-tests.sh', import.meta.url), 'utf8')); } catch { shipped = null; } return shipped; };
// for the review of a revision whose gate runs through the proxy: { file, unproven, outdated }. unproven: it brings
// another version of the gate's script than main has, and none like it ever ran green, in a gate or in a session
// (test-runs.tsv, written by the proxy)
export async function gateScript(root, rev) {
  const gate = parseConfig((await ask(root, ['show', `${rev}:openspec/config.yaml`])).out)?.gate, p = proxied(gate);
  if (!p) return null;
  const file = p.command.split(/\s+/)[0].replace(/^\.\//, '');
  const blob = async (at) => { const r = await ask(root, ['rev-parse', '--verify', '-q', `${at}:${file}`]); return r.code === 0 ? r.out.trim() : null; };
  const v = versionOf((await ask(root, ['show', `${rev}:${p.proxy}`])).out), outdated = !!v && v < (shippedVersion() ?? 0);
  const now = await blob(rev);
  if (!now) return { file, unproven: false, outdated }; // a program, no script of the project
  let proven = now === await blob(`refs/heads/${await mainBranch(root)}`);
  if (!proven) {
    const f = await files(root);
    try { proven = fs.readFileSync(path.join(f.dir, 'test-runs.tsv'), 'utf8').split('\n').some((l) => { const [, code, b, cmd] = l.split('\t'); return code === '0' && b === now && cmd === p.command; }); } catch { /* none yet */ }
    for (const r of proven ? [] : (await loadState(root)).runs.filter((x) => x.state === 'green' && !x.skipped).slice(-20)) if (await blob(r.rev) === now) { proven = true; break; }
  }
  return { file, unproven: !proven, outdated };
}

// ---------------------------------------------------------------- the branch
// local-ci starts at main; when main got commits of its own (a fix made there), local-ci follows by a fast-forward
export async function ensureBranch(root) {
  const main = await mainBranch(root);
  if (!main) throw httpError(409, 'There is no main (or master) branch.');
  const mainHead = await revOf(root, `refs/heads/${main}`);
  const head = await revOf(root, `refs/heads/${BRANCH}`);
  if (!head) {
    const r = await git(root, ['update-ref', '-m', 'openspec-dashboard: local CI starts at main', `refs/heads/${BRANCH}`, mainHead, '']);
    if (r.code) throw httpError(500, `git update-ref: ${r.err}`);
    return { branch: BRANCH, head: mainHead, main };
  }
  if (head !== mainHead && (await isAncestor(root, head, mainHead)) && !(await checkedOut(root, `refs/heads/${BRANCH}`))) {
    await git(root, ['update-ref', '-m', 'openspec-dashboard: local CI follows main', `refs/heads/${BRANCH}`, mainHead, head]);
    return { branch: BRANCH, head: mainHead, main };
  }
  return { branch: BRANCH, head, main };
}
async function checkedOut(root, refName) {
  const r = await ask(root, ['worktree', 'list', '--porcelain']);
  if (r.code) throw httpError(500, `git worktree list: ${r.err}`);
  let cur = null;
  for (const l of r.out.split('\n')) {
    if (l.startsWith('worktree ')) cur = l.slice(9);
    else if (l === `branch ${refName}`) return cur;
  }
  return null;
}
async function isClean(dir) {
  const r = await ask(dir, ['status', '--porcelain', '--untracked-files=no']);
  return r.code === 0 && !r.out.trim();
}

// ---------------------------------------------------------------- failures and their signatures
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
// lines that say what failed (cargo, rustc, Jest/Vitest/Karma, Playwright, JUnit/Maven, pytest, generic shells)
const FAIL_LINE = /^\s*(?:FAIL(?:ED)?\b|✘|✗|×\s|\[FAIL\]|ERROR\b|error(?:\[[A-Z]?\d+\])?:)|\bFAILED\b|\bpanicked at\b|^\s*(?:AssertionError|Error):|^\s*\d+\)\s.*›|Tests? run:.*Failures: [1-9]|\btest result: FAILED|^\s*\d+ failed\b|\bnpm ERR!|ELIFECYCLE|exited with code [1-9]/;
// lines that say only that something failed, not what: shown, but not used to tell two failures apart
const GENERIC = /^(?:test result: FAILED.*|FAILED|failures:|error: (?:test failed|could not compile .*|recipe for target .* failed|process didn't exit successfully.*)|\d+ failed.*|ELIFECYCLE.*|npm ERR!.*|.*exited with code \d+.*|ERROR|(?:[A-Z]+ )*TESTS? FAILED)$/i;
export function normalise(line) {
  return String(line).replace(ANSI, '').replace(/\r/g, '')
    .replace(/\b\d{4}-\d\d-\d\d[T ]\d\d:\d\d(:\d\d)?(\.\d+)?Z?\b/g, 'T')
    .replace(/\b\d\d:\d\d:\d\d(\.\d+)?\b/g, 'T')
    .replace(/\(\s*\d+(\.\d+)?\s*(ms|s|m|sec|seconds?)\s*\)/gi, '')
    .replace(/\b\d+(\.\d+)?\s*(ms|s)\b/g, 'D')
    .replace(/(\/private)?\/(tmp|var\/folders)\/[^\s:'"]+/g, 'TMP')
    .replace(/\b[0-9a-f]{7,64}\b/g, 'H')
    .replace(/:\d+(:\d+)?\b/g, ':N')
    .replace(/\s+/g, ' ').trim().slice(0, 240);
}
export const isFailLine = (line) => FAIL_LINE.test(String(line).replace(ANSI, ''));
export const isSpecific = (norm) => !!norm && !GENERIC.test(norm);
export function signatureOf(lines) {
  const out = [];
  for (const l of lines) { const n = normalise(l); if (n && !out.includes(n)) out.push(n); if (out.length >= 60) break; }
  return out;
}
// a failure that one of the red runs explains: its specific lines are all in that signature
const explains = (sig, norm) => sig.includes(norm);

// ---------------------------------------------------------------- the scheduler, one per repository
// hooks: { runner(run, ctx) → Promise<{ code, runner, host?, fallback? }> } replaces the default (tests, remote);
// onChange() is called after every change of the state (the board reloads).
export function create(root, { onChange = () => {}, log = () => {}, remote = null, pollMs = 5000 } = {}) {
  const live = new Map(); // run id → { child | abort, stop(reason), lines: [] }
  let busy = false, again = false, timer = null, closed = false, seen = null;
  const started = new Set(); // the promises of the runs that go on here
  const ctl = { root, live };
  myStart ??= procStart(process.pid);
  const me = { inst: ++instSeq };
  me.text = JSON.stringify({ pid: process.pid, start: myStart, inst: me.inst });
  instances.add(me.inst);

  // every change of the state goes through one chain, and through a lock file for the other dashboards: two updates
  // never read the same state and lose one write
  let chain = Promise.resolve();
  const locked = async (fn) => {
    const f = `${(await files(root)).state}.lock`, t0 = Date.now();
    while (!takeLock(f, me)) {
      if (Date.now() - t0 > 60e3) throw httpError(503, 'Another dashboard holds the local CI state; try again.');
      await new Promise((r) => setTimeout(r, 50));
    }
    try { return await fn(); } finally { dropLock(f, me); }
  };
  const lock = (fn) => { const p = chain.then(() => locked(fn)); chain = p.catch(() => {}); return p; };
  const update = (fn) => lock(async () => { const s = await loadState(root); const out = await fn(s); await saveState(root, s); onChange(); return out; });

  // a revision on local-ci that needs a run: every approval brings one (the server calls this after the merge)
  // branch: the staging branch it was approved from; staging-<id> names its milestone too (a merge without the skill's
  // message still counts, so a fix milestone is always known as one)
  async function enqueue({ rev, milestones = [], by = '', kind = 'milestone', branch = null } = {}) {
    if (!SHA.test(String(rev))) throw httpError(400, 'Not a commit id.');
    const named = String(branch ?? '').match(/^staging-(m\d+[a-z]?(?:\.\d+)?)$/i);
    if (named && !milestones.includes(`M${named[1].slice(1)}`)) milestones = [...milestones, `M${named[1].slice(1)}`];
    const subject = (await git(root, ['log', '-1', '--format=%s', rev])).out.trim();
    const out = await update(async (s) => {
      if (s.runs.some((r) => r.rev === rev && !['superseded', 'stopped'].includes(r.state))) return null;
      const fixFor = Object.entries(s.fixes ?? {}).filter(([id]) => milestones.includes(id)).map(([, runId]) => runId);
      const run = { id: s.nextId++, rev, subject: subject.slice(0, 200), milestones, by: String(by).slice(0, 100), kind: fixFor.length ? 'fix' : kind, fixFor, at: Date.now(), state: 'queued' };
      s.runs.push(run);
      return run;
    });
    poke();
    return out;
  }

  // the red runs whose failure is not fixed yet (a later green run that contains them, or a dismissal, ends that)
  const openReds = (s) => s.runs.filter((r) => r.state === 'red' && !r.resolvedBy && !r.dismissed && !r.duplicateOf);
  const bringsFix = (run, red) => !!run.fixFor?.includes(red.id) || (!!red.fix && run.milestones.includes(red.fix));
  // the red runs a run has to wait for, and whose failures stop it early: both ask here, so a run that was started is
  // never stopped for a red run that would not have held it
  async function redsAgainst(s, run) {
    const out = [];
    for (const red of openReds(s)) {
      if (red.id === run.id || red.id === run.rerunOf || bringsFix(run, red) || !(await isAncestor(root, red.rev, run.rev))) continue;
      // a revision that brings a fix of a later red run covers the earlier one too (it contains everything)
      if (await coversFix(s, run, red)) continue;
      out.push(red);
    }
    return out;
  }
  // the milestones that may be the fix of a red run ("Fixed in…"): their branch contains its revision, and they are not
  // recorded as a fix yet
  async function fixChoices(s, red) {
    const r = await ask(root, ['for-each-ref', '--contains', red.rev, '--format=%(refname:short)', 'refs/heads/milestone/']);
    return r.out.split('\n').map((b) => b.match(/^milestone\/m(\d+[a-z]?(?:\.\d+)?)$/i)).filter(Boolean).map((m) => `M${m[1].toLowerCase()}`)
      .filter((m) => !(m in (s.fixes ?? {})) && !red.milestones.includes(m));
  }
  // the runs of a milestone that did not start yet follow when it becomes the fix of a red run, or no longer is
  const waitingOf = (s, milestone) => s.runs.filter((r) => ['queued', 'held'].includes(r.state) && r.milestones.includes(milestone));
  const blockerOf = async (s, run) => (await redsAgainst(s, run))[0] ?? null;
  async function coversFix(s, run, red) {
    for (const r of openReds(s)) if (r.id !== red.id && bringsFix(run, r) && (await isAncestor(root, red.rev, r.rev))) return true;
    return false;
  }

  function poke(ms = 50) { if (closed) return; clearTimeout(timer); timer = setTimeout(tick, ms); }
  async function tick() {
    if (closed) return;
    if (busy) { again = true; return; }
    busy = true;
    try { await lock(step); } catch (e) { log(`local CI: ${e.message}`); } finally {
      busy = false;
      if (again) { again = false; poke(); }
    }
  }
  async function step() {
    const cfg = config(root);
    if (!cfg) return;
    const s = await loadState(root);
    let was = JSON.stringify(s);
    const save = async () => { const now = JSON.stringify(s); if (now !== was) { await saveState(root, s); was = JSON.stringify(s); } if (seen !== was) { seen = was; onChange(); } };
    // another dashboard runs the gates of this repository: this one only shows what changed, until that one is gone
    if (closed || !takeLock(path.join((await files(root)).dir, 'ci.owner'), me)) return save();
    // runs that were running when the dashboard stopped: their process went with it (or is stopped now): again
    for (const r of s.runs.filter((x) => x.state === 'running')) {
      const e = live.get(r.id);
      if (e) { if (r.stopRequested && !e.stopped) { e.stopped = { reason: r.stopRequested }; e.stop(); } continue; }
      if ([...started].some((x) => x.id === r.id)) continue; // about to start
      await endGroup(r.pid, r.pidStart);
      if (r.stopRequested) Object.assign(r, { state: 'stopped', stopReason: r.stopRequested, stopRequested: null, phase: null, pid: null });
      else Object.assign(r, { state: 'queued', phase: null, pid: null, restarts: (r.restarts ?? 0) + 1 });
    }
    // green runs whose revision is not in main yet (main was checked out with changes, or it is the first try)
    for (const r of s.runs.filter((x) => x.state === 'green' && !x.merged)) await promote(s, r);
    // a revision that brings the fix covers the runs held for that failure: they run together, in it
    for (const r of s.runs.filter((x) => x.state === 'queued' && x.kind === 'fix')) {
      for (const h of s.runs.filter((x) => (x.state === 'held' || x.state === 'queued') && x.id < r.id)) {
        if (await isAncestor(root, h.rev, r.rev)) { Object.assign(h, { state: 'superseded', supersededBy: r.id, heldBy: null }); }
      }
    }
    // held runs whose blocker went away (dismissed, or a later green run covered it) are queued again
    for (const r of s.runs.filter((x) => x.state === 'held')) {
      const red = await blockerOf(s, r);
      Object.assign(r, red ? { heldBy: red.id } : { state: 'queued', heldBy: null });
    }
    await save();
    // start what may start: one run at a time, two with "parallel" (then on two runners)
    const running = s.runs.filter((x) => x.state === 'running').length;
    const max = cfg.parallel && s.remote ? 2 : 1;
    if (running >= max) return;
    for (const run of s.runs.filter((x) => x.state === 'queued').sort((a, b) => a.id - b.id)) {
      if (!(await revOf(root, run.rev))) { Object.assign(run, { state: 'stopped', stopReason: 'the revision is gone' }); continue; }
      if (run.kind !== 'rerun' && (await onlyDocs(run.rev))) { Object.assign(run, { skipped: 'docs', t1: Date.now(), heldBy: null }); await passed(s, run); continue; } // "Run again" is a wish: it runs
      const red = await blockerOf(s, run);
      if (red) { Object.assign(run, { state: 'held', heldBy: red.id }); continue; }
      // the red runs whose failures would stop this one early (a parallel run that turns red meanwhile adds itself)
      Object.assign(run, { state: 'running', phase: 'prepare', t0: Date.now(), heldBy: null });
      await save();
      const job = { id: run.id };
      // its own gate: the main folder may have another one (an older branch, changes that are not committed)
      const own = parseConfig((await ask(root, ['show', `${run.rev}:openspec/config.yaml`])).out) ?? cfg;
      started.add(job);
      job.done = new Promise((r) => setImmediate(r)).then(() => start(run.id, own, s.remote))
        .catch((e) => { live.delete(run.id); log(`local CI: ${e.message}`); }).finally(() => started.delete(job));
      if (s.runs.filter((x) => x.state === 'running').length >= max) break;
    }
    await save();
  }

  // ---------------------------------------------------------------- one run
  async function start(id, cfg, remoteOn) {
    const f = await files(root);
    await fsp.mkdir(f.logs, { recursive: true });
    const logFile = path.join(f.logs, `run-${id}.log`);
    await update((s) => { const r = s.runs.find((x) => x.id === id); if (r) r.log = logFile; });
    const out = fs.createWriteStream(logFile, { flags: 'w' });
    const failures = [];
    // for the board: a run goes on without it
    const note = (fn) => update((s) => { const r = s.runs.find((x) => x.id === id); if (r) fn(r); }).catch((e) => log(`local CI: ${e.message}`));
    const entry = { lines: failures, stopped: null, stop: () => {}, onPid: (pid) => note((r) => Object.assign(r, { pid, pidStart: procStart(pid) })), onHost: (host) => note((r) => { r.host = host; }), onJob: (job) => note((r) => { r.resume = job; }) };
    live.set(id, entry);
    if (closed) entry.stopped = { shutdown: true };
    await knownReds(id).catch(() => {});
    let partial = '';
    const write = (chunk) => {
      out.write(chunk);
      const text = partial + String(chunk);
      const ls = text.split('\n'); partial = ls.pop();
      for (const l of ls) if (isFailLine(l)) { failures.push(l.replace(ANSI, '').slice(0, 400)); if (failures.length <= 300) knownCheck(id, l); }
    };
    const phase = (name) => note((r) => { r.phase = name; });
    let result;
    try {
      const run = (await loadState(root)).runs.find((x) => x.id === id);
      write(`# local CI run #${id}: ${run.rev.slice(0, 12)} ${run.subject}\n# milestones: ${run.milestones.join(', ') || '—'}\n`);
      const ctx = { root, run, cfg, write, note: (d) => out.write(d), phase, entry, remoteOn };
      // one run per runner: with two at once (parallel), the second one runs here
      const useRemote = remote && remoteOn && ![...live.entries()].some(([k, e]) => k !== id && e.runner === 'remote');
      // where it runs, for the board and the overview (host: once a build Mac has taken it)
      const where = (runner) => { entry.runner = runner; return note((r) => Object.assign(r, { runner, host: null })); };
      await where(useRemote ? 'remote' : 'local');
      if (useRemote && run.resume) await note((r) => { r.t0 = run.resume.t0; }); // it goes on, or is over already
      const r = useRemote ? await remote(ctx) : null;
      if (r && r.code == null) { // no build Mac to run it: here, so nothing waits for a machine
        write(`\n# remote: ${r.fallback} — running it here\n`);
        failures.length = 0; // what a lost build Mac showed says nothing about the run here
        if ([...live.entries()].some(([k, e]) => k !== id && e.runner === 'local')) await waitLocal(id);
        await where('local');
        result = { ...(await runLocal(ctx)), fallback: r.fallback };
      } else result = r ?? await runLocal(ctx);
    } catch (e) {
      write(`\n# local CI: ${e.message}\n`); result = { code: 1, runner: 'local', error: e.message, noAnswer: !!e.noAnswer };
    }
    if (partial && isFailLine(partial)) failures.push(partial.replace(ANSI, '').slice(0, 400));
    // the project's cleanup, while the run still holds its worktree; what it prints is no failure of the gate (a run on a
    // build Mac did it there)
    const stopped = entry.stopped;
    if (result.runner === 'local' && !stopped && !closed && fs.existsSync(worktreeDir(root, 'local'))) {
      await phase('cleanup');
      await cleanup(root, worktreeDir(root, 'local'), 'local-ci', (d) => out.write(d), entry, { OPENSPEC_CI_RUN: String(id), OPENSPEC_CI_SLOT: 'local' }).catch((e) => out.write(`# cleanup: ${e.message}\n`));
    }
    try { entry.cleanup?.(); } catch { /* gone */ }
    await new Promise((r) => out.end(r));
    live.delete(id); knownOf.delete(id);
    for (let i = 1; ; i++) { // the result of a long gate is not lost to a git that is stopped once
      try { await finish(id, result, failures, stopped); break; } catch (e) { if (i === 3) throw e; log(`local CI: ${e.message}`); await new Promise((r) => setTimeout(r, 1000)); }
    }
    // a red one: the other runs compare with it from now on, the failures they showed already included
    for (const [other, e] of live) knownReds(other).then(() => { for (const l of [...e.lines]) knownCheck(other, l); }).catch(() => {});
    poke();
  }

  // the local runner is taken (the other parallel run fell back to it too): this one waits for it
  async function waitLocal(id) {
    while (!closed && [...live.entries()].some(([k, e]) => k !== id && e.runner === 'local')) await new Promise((r) => setTimeout(r, 2000));
  }
  async function runLocal(ctx) { // the computer does not fall asleep by itself meanwhile (a closed lid still does it)
    const awake = process.platform === 'darwin' ? spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' }).on('error', () => {}) : null;
    try { return await runHere(ctx); } finally { awake?.kill(); }
  }
  async function runHere({ run, cfg, write, phase, entry }) {
    const dir = await worktree(root, 'local', run.rev, write);
    // a temp folder of its own (TMPDIR), gone after the run
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `osd-ci-${run.id}-`));
    entry.cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
    run.tmp = tmp;
    const steps = [cfg.precheck && ['precheck', cfg.precheck], ['gate', cfg.gate]].filter(Boolean);
    for (const [name, cmd] of steps) {
      if (entry.stopped) break;
      await phase(name);
      if (entry.stopped) break;
      write(`\n# ── ${name}: ${cmd}\n`);
      const code = await shell(cmd, dir, write, entry, cfg.timeoutMin * 60e3, runEnv(run, 'local'));
      write(`# ── ${name} exit ${code}\n`);
      if (code !== 0) return { code, runner: 'local', failedPhase: name };
    }
    return { code: entry.stopped ? 130 : 0, runner: 'local' };
  }

  // a run that contains a red revision and shows one of its failures: stopped right away (it is held for that fix).
  // The red runs to compare with are looked up again when a run turns red (a parallel one) and every 30 s.
  const knownOf = new Map(); // run id → { seq, at, reds: [{ id, sig: Set }] }
  let knownSeq = 0;
  async function knownReds(id) {
    const seq = ++knownSeq; // a lookup that started earlier never overwrites a later one (it may finish after it)
    const s = await loadState(root);
    const run = s.runs.find((x) => x.id === id);
    const reds = [];
    if (run) for (const red of await redsAgainst(s, run)) reds.push({ id: red.id, sig: new Set((red.signature ?? []).filter(isSpecific)) });
    if ((knownOf.get(id)?.seq ?? 0) > seq) return;
    knownOf.set(id, { seq, at: Date.now(), reds });
  }
  function knownCheck(id, line, again = true) {
    const k = knownOf.get(id);
    if (!k) return;
    const norm = normalise(line);
    if (!isSpecific(norm)) return;
    const red = k.reds.find((r) => r.sig.has(norm));
    const e = live.get(id);
    if (red && e && !e.stopped) { e.stopped = { known: red.id }; e.stop(); return; }
    // not known (yet): a run that turned red a moment ago may not be in the list; look again, at most once a second
    if (!red && again && Date.now() - k.at > 1000) { k.at = Date.now(); knownReds(id).then(() => knownCheck(id, line, false)).catch(() => {}); }
  }

  async function passed(s, run) {
    run.state = 'green';
    // the red runs it contains are fixed now (or were flaky): their follow-ups are done
    for (const red of s.runs.filter((r) => r.state === 'red' && !r.resolvedBy && !r.dismissed)) if (await isAncestor(root, red.rev, run.rev)) red.resolvedBy = run.id;
    // one that was linked to a red run that is done, but is not in this revision, stands for itself again
    for (const r of s.runs) if (r.state === 'red' && !r.resolvedBy && s.runs.some((x) => x.id === r.duplicateOf && x.resolvedBy)) r.duplicateOf = null;
    await promote(s, run);
  }
  // does it bring nothing but .md files and OpenSpec's yaml files to main (e.g. a review of accepted decisions, a rule in
  // openspec/config.yaml; not another gate or precheck: that one has to prove itself)? Then nothing can fail, and it goes
  // there without a gate. Asked when it would start: a revision before it that is red or still runs is not in main, so
  // its files count too. No renames: code that became .md counts as code that is gone
  async function onlyDocs(rev) {
    const main = `refs/heads/${await mainBranch(root)}`;
    const r = await ask(root, ['diff', '--name-only', '--no-renames', '-z', `${main}...${rev}`]); // ...: since they parted
    const changed = r.out.split('\0').filter(Boolean);
    if (r.code !== 0 || !changed.length || !changed.every((f) => /\.md$/i.test(f) || /^openspec\/.*\.ya?ml$/i.test(f))) return false;
    if (!changed.includes('openspec/config.yaml')) return true;
    const gateAt = async (at) => { const c = parseConfig((await ask(root, ['show', `${at}:openspec/config.yaml`])).out); return JSON.stringify([c?.gate, c?.precheck]); };
    return (await gateAt(main)) === (await gateAt(rev));
  }

  async function finish(id, result, failures, stopped) {
    await update(async (s) => {
      const run = s.runs.find((x) => x.id === id);
      if (!run) return;
      // a run on a build Mac may have ended long ago: this Mac slept, or the dashboard was not running
      const t1 = result.t1 > run.t0 ? Math.min(result.t1, Date.now()) : Date.now();
      if (!stopped?.shutdown) run.resume = null;
      Object.assign(run, { t1, code: result.code, runner: result.runner, host: result.host ?? null, fallback: result.fallback ?? null, phase: null, pid: null, pidStart: null, stopRequested: null, failedPhase: result.failedPhase ?? null });
      // remote on, and no build Mac took it: the board shows a warning until one runs there again
      if (result.fallback) s.remoteWarn = { at: Date.now(), why: result.fallback };
      else if (result.host) s.remoteWarn = null;
      if (stopped?.known) { Object.assign(run, { state: 'held', heldBy: stopped.known, stopReason: `stopped early: the known failure of run #${stopped.known}` }); return; }
      if (stopped?.shutdown) { Object.assign(run, { state: 'queued', restarts: (run.restarts ?? 0) + 1 }); return; } // the next dashboard runs it
      if (stopped) { Object.assign(run, { state: 'stopped', stopReason: stopped.reason ?? 'stopped' }); return; }
      // git did not answer before the gate ran: that says nothing about the revision. It waits for another try, three at most
      if (result.noAnswer && (run.restarts ?? 0) < 3) { Object.assign(run, { state: 'queued', restarts: (run.restarts ?? 0) + 1 }); return; }
      if (result.code === 0) {
        await passed(s, run);
        return;
      }
      run.state = 'red';
      run.failures = failures.slice(0, 200);
      run.signature = signatureOf(failures.filter((l) => isSpecific(normalise(l))));
      // red again: this run takes the place of the first one, with its fix milestone, and what waited goes on waiting
      const first = run.rerunOf && s.runs.find((r) => r.id === run.rerunOf && r.state === 'red' && !r.resolvedBy && !r.dismissed);
      if (first) {
        first.dismissed = { at: Date.now(), why: `red again in run #${run.id}` };
        if (first.fix) { run.fix = first.fix; s.fixes[first.fix] = run.id; }
        for (const r of s.runs) {
          if (r.fixFor?.includes(first.id)) r.fixFor = [...new Set([...r.fixFor, run.id])];
          if (r.duplicateOf === first.id) r.duplicateOf = run.id;
          if (r.heldBy === first.id) r.heldBy = run.id;
        }
        run.fixFor = (run.fixFor ?? []).filter((x) => x !== run.id);
      }
      // a failure that an earlier red run in this revision explains: linked to that follow-up, no second one
      const specific = run.signature.filter(isSpecific);
      for (const red of openReds(s)) {
        if (red.id === run.id || !(await isAncestor(root, red.rev, run.rev))) continue;
        const known = specific.filter((n) => explains(red.signature ?? [], n));
        if (specific.length && known.length === specific.length) { run.duplicateOf = red.id; break; }
        if (known.length) run.knownFrom = red.id;
      }
      run.report = await report(run, result);
      // what came after it waits for the fix
      for (const r of s.runs.filter((x) => x.state === 'queued' && x.id > run.id)) {
        if (await isAncestor(root, run.rev, r.rev)) Object.assign(r, { state: 'held', heldBy: run.duplicateOf ?? run.id });
      }
    });
  }

  // the failure, for the session that plans the fix milestone
  async function report(run, result) {
    const f = await files(root);
    const file = path.join(f.logs, `run-${run.id}-failure.md`);
    let tail = '';
    try { tail = (await fsp.readFile(run.log, 'utf8')).replace(ANSI, '').split('\n').slice(-200).join('\n'); } catch { /* no log */ }
    const known = run.knownFrom ? `\nSome of these failures are known from run #${run.knownFrom} (its follow-up covers them); fix the others.\n` : '';
    const md = `# Full gate red: run #${run.id}\n\n- Revision: ${run.rev} (${run.subject})\n- Milestones: ${run.milestones.join(', ') || '—'}\n- Failed step: ${result.failedPhase ?? 'unknown'} (exit ${result.code})\n- Ran on: ${result.host ? `${result.host} (remote)` : 'this computer'}${result.fallback ? ` (fallback: ${result.fallback})` : ''}\n- Full log: ${run.log}\n${known}\n## What failed\n\n${(run.failures ?? []).slice(0, 60).map((l) => `    ${l}`).join('\n') || '    (no failure lines found: see the log)'}\n\n## The end of the log\n\n\`\`\`\n${tail}\n\`\`\`\n`;
    await fsp.writeFile(file, md);
    return file;
  }

  // green: exactly this revision into main; what fails is tried again in the next round
  const promote = (s, run) => intoMain(run).catch((e) => { run.mergeWait = e.message; });
  async function intoMain(run) {
    const main = await mainBranch(root);
    const mainRef = `refs/heads/${main}`;
    const mainHead = await revOf(root, mainRef);
    if (await isAncestor(root, run.rev, mainHead)) { run.merged = { to: main, commit: mainHead, at: Date.now(), already: true }; return; }
    const wt = await checkedOut(root, mainRef);
    if (wt && !(await isClean(wt))) { run.mergeWait = `${main} is checked out in ${wt} with uncommitted changes`; return; }
    let target = run.rev;
    if (!(await isAncestor(root, mainHead, run.rev))) { // main moved on its own: a merge commit
      const mt = await git(root, ['merge-tree', '--write-tree', '--no-messages', mainHead, run.rev]);
      if (mt.code > 1 || mt.code < 0) { run.mergeWait = `git merge-tree: ${mt.err.split('\n')[0] || 'failed'}`; return; }
      if (mt.code) { run.mergeWait = `${main} and the revision conflict: merge ${main} into ${BRANCH} (a session), the next run brings it`; return; }
      const tree = mt.out.split('\n')[0].trim();
      const c = await git(root, ['commit-tree', tree, '-p', mainHead, '-p', run.rev, '-F', '-'], { input: `Local CI green: merge ${BRANCH} ${run.rev.slice(0, 12)} into ${main}\n\nRun #${run.id}${run.milestones.length ? ` (${run.milestones.join(', ')})` : ''}\n` });
      if (c.code !== 0) { run.mergeWait = `git commit-tree: ${c.err || 'failed'}`; return; }
      target = c.out.trim();
    }
    const u = await git(root, ['update-ref', '-m', `openspec-dashboard: local CI run #${run.id} green`, mainRef, target, mainHead]);
    if (u.code !== 0) { run.mergeWait = u.code === -1 ? `git update-ref: ${u.err}` : `${main} moved meanwhile`; return; }
    if (wt) {
      const r = await git(wt, ['read-tree', '-u', '-m', mainHead, target]);
      if (r.code !== 0) { await git(root, ['update-ref', '-m', 'openspec-dashboard: undo', mainRef, mainHead, target]); run.mergeWait = `the checkout in ${wt} could not follow: ${r.err}`; return; }
    }
    run.merged = { to: main, commit: target, at: Date.now() };
    run.mergeWait = null;
  }

  // ---------------------------------------------------------------- actions from the board
  async function action({ action: a, id, on, fix } = {}) {
    if (a === 'remote') { await update((s) => { s.remote = !!on; }); poke(); return { remote: !!on }; }
    const run = (await loadState(root)).runs.find((x) => x.id === Number(id));
    if (!run && a !== 'run-tip') throw httpError(404, 'No such run.');
    if (a === 'stop') {
      const e = live.get(run.id);
      if (!e && run.state === 'running') { // in another dashboard, or not quite started: whoever runs it stops it
        await update((s) => { const r = s.runs.find((x) => x.id === run.id); if (r.state === 'running') r.stopRequested = 'stopped on the board'; });
        poke(); return { stopping: run.id };
      }
      if (e) { e.stopped = { reason: 'stopped on the board' }; e.stop(); return { stopping: run.id }; }
      if (['queued', 'held'].includes(run.state)) { await update((s) => { Object.assign(s.runs.find((x) => x.id === run.id), { state: 'stopped', stopReason: 'removed from the queue on the board' }); }); return { stopped: run.id }; }
      throw httpError(409, 'The run is not queued or running.');
    }
    if (a === 'rerun') { // the same revision once more (a flaky failure, a machine that was in the way)
      // a red one stays open meanwhile: what waits for it goes on only when it is green now
      await update((s) => { const r = s.runs.find((x) => x.id === run.id); if (s.runs.some((x) => (x.id === r.id || x.rerunOf === r.id) && ['queued', 'running', 'held'].includes(x.state))) throw httpError(409, 'It runs or waits already.'); s.runs.push({ ...pick(r), id: s.nextId++, at: Date.now(), state: 'queued', kind: 'rerun', rerunOf: r.id }); });
      poke(); return { queued: true };
    }
    if (a === 'dismiss') { // a red run that needs no fix (the failure was the machine's): what it held goes on
      if (run.state !== 'red') throw httpError(409, 'Only a red run can be dismissed.');
      await update((s) => { for (const r of s.runs) if (r.id === run.id || (r.state === 'red' && r.duplicateOf === run.id)) r.dismissed = { at: Date.now(), why: 'dismissed on the board' }; });
      poke(); return { dismissed: run.id };
    }
    if (a === 'run-anyway') { // a held run without waiting for the fix
      if (run.state !== 'held') throw httpError(409, 'The run is not held.');
      await update((s) => { const r = s.runs.find((x) => x.id === run.id); Object.assign(r, { state: 'queued', heldBy: null }); r.fixFor = [...new Set([...(r.fixFor ?? []), ...openReds(s).map((x) => x.id)])]; });
      poke(); return { queued: run.id };
    }
    if (a === 'fix') { // the fix milestone of a red run: its id is recorded, so its approval releases what waits
      if (run.state !== 'red') throw httpError(409, 'Only a red run gets a fix milestone.');
      if (!MS_ID.test(String(fix))) throw httpError(400, 'Not a milestone id.');
      await update((s) => { s.fixes[fix] = run.id; s.runs.find((x) => x.id === run.id).fix = fix; });
      return { fix, run: run.id };
    }
    if (a === 'link') { // the red run is fixed in a milestone that is there already (fix: its id; null: not any more)
      const to = fix ?? null;
      if (to !== null && !MS_ID.test(String(to))) throw httpError(400, 'Not a milestone id.');
      await update(async (s) => {
        const r = s.runs.find((x) => x.id === run.id);
        if (!openReds(s).includes(r)) throw httpError(409, 'Only a red run that is not fixed yet can be linked to its fix.');
        if (to !== null && !(await fixChoices(s, r)).includes(to)) throw httpError(409, `${to} cannot be the fix of run #${r.id}: its branch does not contain that revision, or it is a fix already.`);
        s.linked ??= {};
        if (s.linked[r.fix]) {
          for (const x of waitingOf(s, r.fix)) { x.fixFor = (x.fixFor ?? []).filter((y) => y !== r.id); if (x.kind === 'fix' && !x.fixFor.length) x.kind = 'milestone'; }
          delete s.fixes[r.fix]; delete s.linked[r.fix];
          r.fix = Object.keys(s.fixes).findLast((m) => s.fixes[m] === r.id) ?? null; // the one 🛠 Fix made before, if any
        }
        if (to === null) return;
        s.fixes[to] = r.id; s.linked[to] = true; r.fix = to;
        for (const x of waitingOf(s, to)) { x.fixFor = [...new Set([...(x.fixFor ?? []), r.id])]; x.kind = 'fix'; } // approved already
      });
      poke(); return { fix: to, run: run.id };
    }
    throw httpError(400, 'Unknown action.');
  }
  const pick = (r) => ({ rev: r.rev, subject: r.subject, milestones: r.milestones, by: r.by, fixFor: r.fixFor ?? [] });

  // ---------------------------------------------------------------- what the board shows
  // a running gate against the last green one: { progress (%), lastMs (how long that one took) }, {} without one
  let ref = null;
  async function progress(run, all) {
    const last = all.findLast((x) => x.state === 'green' && x.log && x.t0 && x.t1);
    if (!run.log) return {};
    const text = await fsp.readFile(run.log, 'utf8').catch(() => '');
    const quiet = text ? quietOf(text, (await fsp.stat(run.log).catch(() => null))?.mtimeMs ?? Date.now()) : 0;
    if (!last) return { quiet };
    if (ref?.log !== last.log) ref = { log: last.log, text: await fsp.readFile(last.log, 'utf8').catch(() => '') };
    return { quiet, progress: progressOf(text, ref.text), lastMs: last.t1 - last.t0 };
  }
  async function status() {
    const cfg = config(root);
    if (!cfg) return null;
    const s = await loadState(root);
    const main = await mainBranch(root);
    const head = await revOf(root, `refs/heads/${BRANCH}`);
    const mainHead = main ? await revOf(root, `refs/heads/${main}`) : null;
    const ahead = head && mainHead ? Number((await git(root, ['rev-list', '--count', `${mainHead}..${head}`])).out.trim()) || 0 : 0;
    const runs = s.runs.slice(-20).reverse().map((r) => ({ ...r, failures: (r.failures ?? []).slice(0, 12), signature: undefined, live: live.has(r.id) }));
    for (const r of runs) if (r.state === 'running') Object.assign(r, await progress(r, s.runs));
    for (const red of openReds(s)) { const r = runs.find((x) => x.id === red.id); if (r) r.fixChoices = await fixChoices(s, red); }
    // the fixes picked with "Fixed in…", and the folder that has their branch (the main checkout, too)
    const linked = [];
    for (const m of Object.keys(s.linked ?? {})) linked.push({ milestone: m, dir: await checkedOut(root, `refs/heads/milestone/${m.toLowerCase()}`) });
    return { branch: BRANCH, head, main, mainHead, ahead, remote: !!s.remote, remoteWarn: s.remote ? s.remoteWarn ?? null : null, parallel: cfg.parallel, precheck: cfg.precheck, gate: cfg.gate, requires: cfg.requires, runs, fixes: s.fixes ?? {}, linked };
  }
  async function logTail(id, lines = 200) {
    const run = (await loadState(root)).runs.find((x) => x.id === Number(id));
    if (!run?.log) throw httpError(404, 'No log for that run.');
    let t = '';
    try { t = await fsp.readFile(run.log, 'utf8'); } catch { throw httpError(404, 'The log is gone.'); }
    return { id: run.id, state: run.state, phase: run.phase ?? null, text: t.replace(ANSI, '').split('\n').slice(-Math.min(2000, lines)).join('\n') };
  }

  // the gates that run here end with the dashboard, and wait in the queue for the next one; at most 8 s, a run that is
  // not done by then is found by the next dashboard (step)
  async function close() {
    if (closed) return;
    closed = true; clearTimeout(timer); clearInterval(poll);
    for (const e of live.values()) { e.stopped ??= { shutdown: true }; e.stop(); }
    const rest = async () => { await chain; await Promise.all([...started].map((x) => x.done)); await chain; };
    let t; await Promise.race([rest(), new Promise((r) => { t = setTimeout(r, 8000); })]); clearTimeout(t);
    instances.delete(me.inst);
    try { dropLock(path.join((await files(root)).dir, 'ci.owner'), me); } catch { /* the repository is gone */ }
  }
  // now and then on its own: main may be clean again, and other dashboards write into the state too
  let shown = '';
  const poll = setInterval(async () => {
    poke(0);
    try { // the board follows a running gate's progress
      const s = await loadState(root), now = [];
      for (const r of s.runs) if (r.state === 'running') { const p = await progress(r, s.runs); now.push(`${r.id}:${p.progress}:${Math.floor(p.quiet / 60)}`); };
      if (now.join() !== shown) { shown = now.join(); if (!closed) onChange(); }
    } catch { /* the next round */ }
  }, pollMs);
  poll.unref();
  poke(500);
  return Object.assign(ctl, { enqueue, tick: poke, action, status, logTail, close, config: () => config(root) });
}

// what a run tells its gate, so that two runs (and a session's own checks) never share a name: a gate that names
// images, containers, volumes, networks or ports derives them from OPENSPEC_CI_SLOT (or the checkout's folder)
export const runEnv = (run, slot) => ({ OPENSPEC_LOCAL_CI: '1', OPENSPEC_CI_RUN: String(run.id), OPENSPEC_CI_SLOT: slot, OPENSPEC_CI_REV: run.rev, ...(run.tmp ? { TMPDIR: run.tmp } : {}) });

// ---------------------------------------------------------------- the remote runner (a build Mac of offload.mjs)
// the steps as one shell script with markers ("# ── gate: …", "# ── gate exit 1"): the board follows the step, and the
// failed one is known. → the result, or { fallback } when no build Mac takes it (the run goes on here).
// clean ({ run, timeoutMin }, the project's cleanup) runs there after the steps, green or red, and changes no exit code; a
// stopped run ends without it, and the next run's cleanup takes what it left.
// A build Mac keeps only what makes the next run quick: LIMIT_GB=1 for a cleanup with a size limit, then the images that
// lost their tag during this run go (never the ones that were untagged before: other projects') and the VM's free space
// goes back to macOS. Not while another build runs there.
const LIMITED = `$t = shift; $p = fork // die; if (!$p) { setpgrp 0, 0; exec @ARGV; exit 127 }
sub over { kill "TERM", -$p; sleep 1; kill "KILL", -$p; exit $_[0] }
$SIG{ALRM} = sub { over(142) }; $SIG{TERM} = $SIG{INT} = $SIG{HUP} = sub { over(143) };
alarm $t; waitpid $p, 0; exit($? & 127 ? 128 + ($? & 127) : $? >> 8)`; // macOS has no timeout command
const UNTAGGED = 'podman images -q --no-trunc --filter dangling=true';
const IMAGES_BEFORE = `${UNTAGGED} > "$osd_tmp/untagged" 2>/dev/null || rm -f "$osd_tmp/untagged"; `;
const IMAGES_AFTER = `if [ -f "$TMPDIR/untagged" ] && [ "$(ls "$HOME/.openspec-offload/jobs" 2>/dev/null | wc -l)" -le 1 ] && ${UNTAGGED} > "$TMPDIR/untagged-now"; then
  sort -u "$TMPDIR/untagged" > "$TMPDIR/before"; sort -u "$TMPDIR/untagged-now" | comm -13 "$TMPDIR/before" - > "$TMPDIR/new"
  echo "cleanup: $(wc -l < "$TMPDIR/new" | tr -d ' ') image(s) lost their tag in this run"
  xargs podman rmi < "$TMPDIR/new" >/dev/null
  podman machine ssh sudo fstrim -av
fi`;
export function stepScript(cfg, env = {}, clean = null) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const steps = [cfg.precheck && ['precheck', cfg.precheck], ['gate', cfg.gate]].filter(Boolean);
  // a temp folder of its own there too, gone after the run (also when it is stopped)
  const run = String(env.OPENSPEC_CI_RUN ?? '').replace(/\D/g, '') || '0';
  // like a run here: the usual permissions and enough open files (the build Mac's own files are private, and macOS starts
  // programs with 256); macOS's TMPDIR ends with a slash, and a path with two of them is another one for some tests
  const tmp = `umask 022; ulimit -n 65536 2>/dev/null; osd_tmp=\${TMPDIR:-/tmp}; osd_tmp=$(mktemp -d "\${osd_tmp%/}/osd-ci-${run}-XXXXXX") || exit 1; export TMPDIR="$osd_tmp"; trap 'rm -rf "$osd_tmp"' EXIT; trap 'exit 143' TERM INT HUP; `;
  const exp = Object.entries(env).filter(([k]) => k !== 'TMPDIR').map(([k, v]) => `export ${k}=${q(v)}; `).join('');
  const all = steps.map(([name, cmd]) => `echo ${q(`# ── ${name}: ${cmd}`)}; ( ${cmd}\n); c=$?; echo "# ── ${name} exit $c"; [ $c -eq 0 ] || exit $c`).join('; ') + '; exit 0';
  if (!clean) return tmp + exp + all;
  const run1 = `OPENSPEC_CLEANUP=local-ci LIMIT_GB=1 perl -e ${q(LIMITED)} ${Math.ceil(clean.timeoutMin * 60)} /bin/zsh -c ${q(`( ${clean.run}\n); c=$?\n${IMAGES_AFTER}\nexit $c`)}`;
  const free = `$(df -k . | awk 'NR==2{print $4}')`;
  return `${tmp}${exp}${IMAGES_BEFORE}( ${all} ); osd_code=$?; echo; echo ${q(`${CLEANUP_MARK}${clean.run}`)}; osd_free=${free}; ${run1}; c=$?; `
    + `echo "# ── cleanup exit $c · $(( (${free} - osd_free) / 1000000 )) GB freed"; exit $osd_code`;
}
const CLEANUP_MARK = '# ── cleanup (local-ci): ';
// note: writes to the log only; what the cleanup prints is no failure of the gate
export const offloadRunner = (offload) => async ({ root, run, cfg, write, note = write, phase, entry }) => {
  const clean = cleanupConfig(root);
  let failed = null, rest = '', cleaning = false;
  const line = (l) => { // whole lines, with their line break: a marker may come in two parts
    if (clean && !cleaning && l.startsWith(CLEANUP_MARK)) { cleaning = true; phase('cleanup'); }
    if (cleaning) return note(l);
    write(l);
    const m = l.match(/^# ── (\w+)(?:: | exit (\d+))/);
    if (m) { if (m[2] == null) phase(m[1]); else if (m[2] !== '0') failed = m[1]; }
  };
  const utf8 = new StringDecoder('utf8');
  const onData = (d) => { const ls = (rest + (typeof d === 'string' ? d : utf8.write(d))).split('\n'); rest = ls.pop(); for (const l of ls) line(`${l}\n`); };
  const result = (r) => ({ code: r.code, runner: 'remote', host: r.host, t1: r.t1, ...(r.code ? { failedPhase: failed } : {}) });
  // started there before the dashboard was restarted: its output from the start, and its result
  if (run.resume) {
    await phase('gate');
    const r = await offload.runCommand({ root: worktreeDir(root, 'remote'), command: cfg.gate, onData, entry, resume: run.resume });
    if (rest) { line(rest); rest = ''; }
    if (r.fallback) return { fallback: r.fallback };
    if (!r.gone) return result(r);
    write(`# remote: ${run.resume.host} does not know this run any more\n`);
  }
  const dir = await worktree(root, 'remote', run.rev, write);
  await phase('upload');
  if (entry.stopped) return { code: 130, runner: 'remote' };
  // timeoutMin counts per step, as here
  const timeoutMin = cfg.timeoutMin * (cfg.precheck ? 2 : 1) + (clean?.timeoutMin ?? 0);
  const r = await offload.runCommand({ timeoutMin, root: dir, command: stepScript(cfg, runEnv(run, 'remote'), clean), onData, entry, requires: cfg.requires });
  if (rest) line(rest);
  if (r.fallback) return { fallback: r.fallback };
  return result(r);
};

// ---------------------------------------------------------------- helpers: the worktree and the shell
export const worktreeDir = (root, slot) => path.join(path.dirname(root), `${path.basename(root)}.worktrees`, `local-ci${slot === 'local' ? '' : `-${slot}`}`);
// a detached worktree at the revision; build output that git ignores (target/, node_modules/) stays between runs
export async function worktree(root, slot, rev, write = () => {}) {
  const dir = worktreeDir(root, slot);
  // a git that is stopped leaves its index.lock behind, and the next try would fail on it: only this run works here
  const own = (at, args) => ask(at, args).catch((e) => { try { fs.rmSync(path.resolve(dir, fs.readFileSync(path.join(dir, '.git'), 'utf8').replace(/^gitdir: /, '').trim(), 'index.lock'), { force: true }); } catch { /* none */ } throw e; });
  if (!fs.existsSync(path.join(dir, '.git'))) {
    await fsp.mkdir(path.dirname(dir), { recursive: true });
    if (fs.existsSync(dir)) throw httpError(409, `${dir} exists but is no worktree.`);
    const r = await own(root, ['worktree', 'add', '--detach', dir, rev]);
    if (r.code) throw httpError(409, `git worktree add: ${r.err}`);
    write(`# worktree ${dir} (new)\n`);
  } else {
    const r = await own(dir, ['checkout', '--detach', '--force', rev]);
    if (r.code) throw httpError(409, `git checkout: ${r.err}`);
    await own(dir, ['clean', '-fdq']);
    write(`# worktree ${dir}\n`);
  }
  return dir;
}
// the gate under the user's login shell (the dashboard may run as a service with a short PATH)
const EXTRA_PATH = [path.join(os.homedir(), '.cargo', 'bin'), path.join(os.homedir(), '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
export function shell(cmd, cwd, write, entry, timeout, extraEnv = {}) {
  return new Promise((resolve) => {
    const sh = process.env.SHELL && /\/(zsh|bash)$/.test(process.env.SHELL) ? process.env.SHELL : '/bin/zsh';
    const env = { ...process.env, PATH: [...new Set([...EXTRA_PATH, ...(process.env.PATH ?? '').split(':')])].filter(Boolean).join(':'), OPENSPEC_LOCAL_CI: '1', ...extraEnv };
    const p = spawn(sh, ['-l', '-c', cmd], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const kill = (sig) => { try { process.kill(-p.pid, sig); } catch { /* gone */ } };
    // the whole process group: SIGTERM, then SIGKILL for what is left after 5 s (a child that ignores it, a daemon)
    entry.stop = () => { kill('SIGTERM'); setTimeout(() => kill('SIGKILL'), 5000).unref(); };
    entry.pid = p.pid; entry.onPid?.(p.pid);
    let timedOut = false; // red with 124, whatever the gate makes of the signal
    const t = setTimeout(() => { timedOut = true; write(`\n# local CI: timed out after ${Math.round(timeout / 60000)} min\n`); entry.stop(); }, timeout);
    p.stdout.on('data', write); p.stderr.on('data', write);
    p.on('error', (e) => { write(`\n# ${e.message}\n`); resolve(127); });
    // done when the shell ends: a child that keeps the output open (left running in the background) does not hold the
    // run; its last output still comes for 2 s, then the group is ended
    let done = false;
    const end = (code, sig) => { if (done) return; done = true; clearTimeout(t); kill('SIGKILL'); resolve(timedOut ? 124 : code ?? (sig ? 128 + (os.constants.signals[sig] ?? 15) : 1)); };
    p.on('exit', (code, sig) => { setTimeout(() => end(code, sig), 2000).unref(); });
    p.on('close', (code, sig) => end(code, sig));
  });
}
