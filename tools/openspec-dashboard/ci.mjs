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
// failure reports in <git common dir>/openspec-dashboard/ci/.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8').trim() }); });
    if (input != null) child.stdin.end(input);
  });
}
const httpError = (status, message) => Object.assign(new Error(message), { status });
const isAncestor = async (root, a, b) => a === b || (await git(root, ['merge-base', '--is-ancestor', a, b])).code === 0;
const revOf = async (root, ref) => { const r = await git(root, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]); return r.code === 0 ? r.out.trim() : null; };
export async function mainBranch(root) {
  for (const b of ['main', 'master']) if (await revOf(root, `refs/heads/${b}`)) return b;
  return null;
}
async function commonDir(root) {
  const r = await git(root, ['rev-parse', '--git-common-dir']);
  if (r.code) throw httpError(409, 'Not a git repository.');
  return path.resolve(root, r.out.trim());
}

// ---------------------------------------------------------------- the configuration (openspec/config.yaml)
// a flat block: "localCi:" and indented "key: value" lines below it (no YAML library: the dashboard has no dependencies)
export function config(root) {
  let txt;
  try { txt = fs.readFileSync(path.join(root, 'openspec', 'config.yaml'), 'utf8'); } catch { return null; }
  const lines = txt.split('\n');
  const at = lines.findIndex((l) => /^localCi:\s*(#.*)?$/.test(l));
  if (at < 0) return null;
  const out = {};
  for (const l of lines.slice(at + 1)) {
    if (!l.trim() || /^\s+#/.test(l)) continue;
    if (!/^\s/.test(l)) break;
    const m = l.match(/^\s+([A-Za-z]+):\s*(.*?)\s*$/);
    if (!m) continue;
    let v = m[2];
    if (/^'.*'$/.test(v)) v = v.slice(1, -1).replace(/''/g, "'");
    else if (/^".*"$/.test(v)) v = v.slice(1, -1).replace(/\\"/g, '"');
    else v = v.replace(/\s+#.*$/, '');
    out[m[1]] = v;
  }
  if (!out.gate) return null;
  return {
    gate: out.gate,
    precheck: out.precheck || null,
    requires: (out.requires ?? '').split(/[\s,]+/).filter((x) => /^[\w.+-]{1,40}$/.test(x)),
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
  try {
    const s = JSON.parse(await fsp.readFile((await files(root)).state, 'utf8'));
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
  const r = await git(root, ['worktree', 'list', '--porcelain']);
  let cur = null;
  for (const l of r.out.split('\n')) {
    if (l.startsWith('worktree ')) cur = l.slice(9);
    else if (l === `branch ${refName}`) return cur;
  }
  return null;
}
async function isClean(dir) {
  const r = await git(dir, ['status', '--porcelain', '--untracked-files=no']);
  return r.code === 0 && !r.out.trim();
}

// ---------------------------------------------------------------- failures and their signatures
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;
// lines that say what failed (cargo, rustc, Jest/Vitest/Karma, Playwright, JUnit/Maven, pytest, generic shells)
const FAIL_LINE = /^\s*(?:FAIL(?:ED)?\b|✘|✗|×\s|\[FAIL\]|ERROR\b|error(?:\[[A-Z]?\d+\])?:)|\bFAILED\b|\bpanicked at\b|^\s*(?:AssertionError|Error):|^\s*\d+\)\s.*›|Tests? run:.*Failures: [1-9]|\btest result: FAILED|^\s*\d+ failed\b|\bnpm ERR!|ELIFECYCLE|exited with code [1-9]/;
// lines that say only that something failed, not what: shown, but not used to tell two failures apart
const GENERIC = /^(?:test result: FAILED.*|FAILED|failures:|error: (?:test failed|could not compile .*|recipe for target .* failed|process didn't exit successfully.*)|\d+ failed.*|ELIFECYCLE.*|npm ERR!.*|.*exited with code \d+.*|ERROR)$/i;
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
export function create(root, { onChange = () => {}, log = () => {}, remote = null } = {}) {
  const live = new Map(); // run id → { child | abort, stop(reason), lines: [] }
  let busy = false, again = false, timer = null, closed = false;
  const ctl = { root, live };

  // every change of the state goes through one chain: two updates never read the same state and lose one write
  let chain = Promise.resolve();
  const lock = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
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
  async function blockerOf(s, run) {
    for (const red of openReds(s)) {
      if (red.id === run.id || !(await isAncestor(root, red.rev, run.rev))) continue;
      if (run.fixFor?.includes(red.id) || (red.fix && run.milestones.includes(red.fix))) continue; // brings the fix
      // a revision that brings a fix of a later red run covers the earlier one too (it contains everything)
      if (await coversFix(s, run, red)) continue;
      return red;
    }
    return null;
  }
  async function coversFix(s, run, red) {
    for (const r of openReds(s)) if (r.id !== red.id && (await isAncestor(root, red.rev, r.rev)) && (run.fixFor?.includes(r.id) || (r.fix && run.milestones.includes(r.fix)))) return true;
    return false;
  }

  function poke(ms = 50) { if (closed) return; clearTimeout(timer); timer = setTimeout(tick, ms); }
  async function tick() {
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
    let s = await loadState(root);
    let changed = false;
    // runs that were running when the dashboard stopped: their process went with it (or is stopped now): again
    for (const r of s.runs.filter((x) => x.state === 'running' && !live.has(x.id))) {
      if (r.pid) { try { process.kill(-r.pid, 'SIGTERM'); } catch { /* gone */ } }
      Object.assign(r, { state: 'queued', phase: null, pid: null, restarts: (r.restarts ?? 0) + 1 });
      changed = true;
    }
    // green runs whose revision is not in main yet (main was checked out with changes, or it is the first try)
    for (const r of s.runs.filter((x) => x.state === 'green' && !x.merged)) { await promote(s, r); changed = true; }
    // a revision that brings the fix covers the runs held for that failure: they run together, in it
    for (const r of s.runs.filter((x) => x.state === 'queued' && x.kind === 'fix')) {
      for (const h of s.runs.filter((x) => (x.state === 'held' || x.state === 'queued') && x.id < r.id)) {
        if (await isAncestor(root, h.rev, r.rev)) { Object.assign(h, { state: 'superseded', supersededBy: r.id, heldBy: null }); changed = true; }
      }
    }
    // held runs whose blocker went away (dismissed, or a later green run covered it) are queued again
    for (const r of s.runs.filter((x) => x.state === 'held')) {
      if (!(await blockerOf(s, r))) { Object.assign(r, { state: 'queued', heldBy: null }); changed = true; }
    }
    if (changed) { await saveState(root, s); onChange(); s = await loadState(root); }
    // start what may start: one run at a time, two with "parallel" (then on two runners)
    const running = s.runs.filter((x) => x.state === 'running').length;
    const max = cfg.parallel && s.remote ? 2 : 1;
    if (running >= max) return;
    for (const run of s.runs.filter((x) => x.state === 'queued').sort((a, b) => a.id - b.id)) {
      if (!(await revOf(root, run.rev))) { Object.assign(run, { state: 'stopped', stopReason: 'the revision is gone' }); continue; }
      const red = await blockerOf(s, run);
      if (red) { Object.assign(run, { state: 'held', heldBy: red.id }); continue; }
      // the red runs whose failures would stop this one early (a parallel run that turns red meanwhile adds itself)
      Object.assign(run, { state: 'running', phase: 'prepare', t0: Date.now(), heldBy: null });
      await saveState(root, s); onChange();
      setImmediate(() => start(run.id, cfg, s.remote));
      if (s.runs.filter((x) => x.state === 'running').length >= max) break;
    }
    await saveState(root, s); onChange();
  }

  // ---------------------------------------------------------------- one run
  async function start(id, cfg, remoteOn) {
    const f = await files(root);
    await fsp.mkdir(f.logs, { recursive: true });
    const logFile = path.join(f.logs, `run-${id}.log`);
    await update((s) => { const r = s.runs.find((x) => x.id === id); if (r) r.log = logFile; });
    const out = fs.createWriteStream(logFile, { flags: 'w' });
    const failures = [];
    const entry = { lines: failures, stopped: null, stop: () => {}, onPid: (pid) => update((s) => { const r = s.runs.find((x) => x.id === id); if (r) r.pid = pid; }) };
    live.set(id, entry);
    await knownReds(id).catch(() => {});
    let partial = '';
    const write = (chunk) => {
      out.write(chunk);
      const text = partial + String(chunk);
      const ls = text.split('\n'); partial = ls.pop();
      for (const l of ls) if (isFailLine(l)) { failures.push(l.replace(ANSI, '').slice(0, 400)); if (failures.length <= 300) knownCheck(id, l); }
    };
    const phase = (name) => update((s) => { const r = s.runs.find((x) => x.id === id); if (r) r.phase = name; });
    let result;
    try {
      const run = (await loadState(root)).runs.find((x) => x.id === id);
      write(`# local CI run #${id}: ${run.rev.slice(0, 12)} ${run.subject}\n# milestones: ${run.milestones.join(', ') || '—'}\n`);
      const ctx = { root, run, cfg, write, phase, entry, remoteOn };
      // one run per runner: with two at once (parallel), the second one runs here
      const useRemote = remote && remoteOn && ![...live.entries()].some(([k, e]) => k !== id && e.runner === 'remote');
      entry.runner = useRemote ? 'remote' : 'local';
      const r = useRemote ? await remote(ctx) : null;
      if (r && r.code == null) { // no build Mac to run it: here, so nothing waits for a machine
        write(`# remote: ${r.fallback} — running it here\n`);
        if ([...live.entries()].some(([k, e]) => k !== id && e.runner === 'local')) await waitLocal(id);
        entry.runner = 'local';
        result = { ...(await runLocal(ctx)), fallback: r.fallback };
      } else result = r ?? await runLocal(ctx);
    } catch (e) {
      write(`\n# local CI: ${e.message}\n`); result = { code: 1, runner: 'local', error: e.message };
    }
    if (partial && isFailLine(partial)) failures.push(partial.replace(ANSI, '').slice(0, 400));
    try { entry.cleanup?.(); } catch { /* gone */ }
    await new Promise((r) => out.end(r));
    live.delete(id); knownOf.delete(id);
    await finish(id, result, failures, entry.stopped);
    // a red one: the other runs compare with it from now on, the failures they showed already included
    for (const [other, e] of live) knownReds(other).then(() => { for (const l of [...e.lines]) knownCheck(other, l); }).catch(() => {});
    poke();
  }

  // the local runner is taken (the other parallel run fell back to it too): this one waits for it
  async function waitLocal(id) {
    while (!closed && [...live.entries()].some(([k, e]) => k !== id && e.runner === 'local')) await new Promise((r) => setTimeout(r, 2000));
  }
  async function runLocal({ run, cfg, write, phase, entry }) {
    const dir = await worktree(root, 'local', run.rev, write);
    // a temp folder of its own (TMPDIR), gone after the run
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `osd-ci-${run.id}-`));
    entry.cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
    run.tmp = tmp;
    const steps = [cfg.precheck && ['precheck', cfg.precheck], ['gate', cfg.gate]].filter(Boolean);
    for (const [name, cmd] of steps) {
      if (entry.stopped) break;
      await phase(name);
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
    if (run) for (const red of openReds(s)) {
      if (red.id === id || run.fixFor?.includes(red.id) || (red.fix && run.milestones.includes(red.fix))) continue;
      if (await isAncestor(root, red.rev, run.rev)) reds.push({ id: red.id, sig: new Set((red.signature ?? []).filter(isSpecific)) });
    }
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

  async function finish(id, result, failures, stopped) {
    await update(async (s) => {
      const run = s.runs.find((x) => x.id === id);
      if (!run) return;
      Object.assign(run, { t1: Date.now(), code: result.code, runner: result.runner, host: result.host ?? null, fallback: result.fallback ?? null, phase: null, pid: null, failedPhase: result.failedPhase ?? null });
      // remote on, and no build Mac took it: the board shows a warning until one runs there again
      if (result.fallback) s.remoteWarn = { at: Date.now(), why: result.fallback };
      else if (result.host) s.remoteWarn = null;
      if (stopped?.known) { Object.assign(run, { state: 'held', heldBy: stopped.known, stopReason: `stopped early: the known failure of run #${stopped.known}` }); return; }
      if (stopped) { Object.assign(run, { state: 'stopped', stopReason: stopped.reason ?? 'stopped' }); return; }
      if (result.code === 0) {
        run.state = 'green';
        // the red runs it contains are fixed now (or were flaky): their follow-ups are done
        for (const red of openReds(s)) if (await isAncestor(root, red.rev, run.rev)) red.resolvedBy = run.id;
        await promote(s, run);
        return;
      }
      run.state = 'red';
      run.failures = failures.slice(0, 200);
      run.signature = signatureOf(failures.filter((l) => isSpecific(normalise(l))));
      if (!run.signature.length && result.failedPhase) run.signature = [`${result.failedPhase} failed`];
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

  // green: exactly this revision into main
  async function promote(s, run) {
    const main = await mainBranch(root);
    const mainRef = `refs/heads/${main}`;
    const mainHead = await revOf(root, mainRef);
    if (await isAncestor(root, run.rev, mainHead)) { run.merged = { to: main, commit: mainHead, at: Date.now(), already: true }; return; }
    const wt = await checkedOut(root, mainRef);
    if (wt && !(await isClean(wt))) { run.mergeWait = `${main} is checked out in ${wt} with uncommitted changes`; return; }
    let target = run.rev;
    if (!(await isAncestor(root, mainHead, run.rev))) { // main moved on its own: a merge commit
      const mt = await git(root, ['merge-tree', '--write-tree', '--no-messages', mainHead, run.rev]);
      if (mt.code !== 0) { run.mergeWait = `${main} and the revision conflict: merge ${main} into ${BRANCH} (a session), the next run brings it`; return; }
      const tree = mt.out.split('\n')[0].trim();
      const c = await git(root, ['commit-tree', tree, '-p', mainHead, '-p', run.rev, '-F', '-'], { input: `Local CI green: merge ${BRANCH} ${run.rev.slice(0, 12)} into ${main}\n\nRun #${run.id}${run.milestones.length ? ` (${run.milestones.join(', ')})` : ''}\n` });
      if (c.code !== 0) { run.mergeWait = `git commit-tree: ${c.err || 'failed'}`; return; }
      target = c.out.trim();
    }
    const u = await git(root, ['update-ref', '-m', `openspec-dashboard: local CI run #${run.id} green`, mainRef, target, mainHead]);
    if (u.code !== 0) { run.mergeWait = `${main} moved meanwhile`; return; }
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
      if (e) { e.stopped = { reason: 'stopped on the board' }; e.stop(); return { stopping: run.id }; }
      if (['queued', 'held'].includes(run.state)) { await update((s) => { Object.assign(s.runs.find((x) => x.id === run.id), { state: 'stopped', stopReason: 'removed from the queue on the board' }); }); return { stopped: run.id }; }
      throw httpError(409, 'The run is not queued or running.');
    }
    if (a === 'rerun') { // the same revision once more (a flaky failure, a machine that was in the way)
      if (live.has(run.id)) throw httpError(409, 'It runs already.');
      await update((s) => { const r = s.runs.find((x) => x.id === run.id); if (r.state === 'red') r.dismissed = { at: Date.now(), why: 'run again' }; s.runs.push({ ...pick(r), id: s.nextId++, at: Date.now(), state: 'queued', kind: 'rerun', rerunOf: r.id }); });
      poke(); return { queued: true };
    }
    if (a === 'dismiss') { // a red run that needs no fix (the failure was the machine's): what it held goes on
      if (run.state !== 'red') throw httpError(409, 'Only a red run can be dismissed.');
      await update((s) => { s.runs.find((x) => x.id === run.id).dismissed = { at: Date.now(), why: 'dismissed on the board' }; });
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
    throw httpError(400, 'Unknown action.');
  }
  const pick = (r) => ({ rev: r.rev, subject: r.subject, milestones: r.milestones, by: r.by, fixFor: r.fixFor ?? [] });

  // ---------------------------------------------------------------- what the board shows
  async function status() {
    const cfg = config(root);
    if (!cfg) return null;
    const s = await loadState(root);
    const main = await mainBranch(root);
    const head = await revOf(root, `refs/heads/${BRANCH}`);
    const mainHead = main ? await revOf(root, `refs/heads/${main}`) : null;
    const ahead = head && mainHead ? Number((await git(root, ['rev-list', '--count', `${mainHead}..${head}`])).out.trim()) || 0 : 0;
    const runs = s.runs.slice(-20).reverse().map((r) => ({ ...r, failures: (r.failures ?? []).slice(0, 12), signature: undefined, live: live.has(r.id) }));
    return { branch: BRANCH, head, main, mainHead, ahead, remote: !!s.remote, remoteWarn: s.remote ? s.remoteWarn ?? null : null, parallel: cfg.parallel, precheck: cfg.precheck, gate: cfg.gate, requires: cfg.requires, runs, fixes: s.fixes ?? {} };
  }
  async function logTail(id, lines = 200) {
    const run = (await loadState(root)).runs.find((x) => x.id === Number(id));
    if (!run?.log) throw httpError(404, 'No log for that run.');
    let t = '';
    try { t = await fsp.readFile(run.log, 'utf8'); } catch { throw httpError(404, 'The log is gone.'); }
    return { id: run.id, state: run.state, phase: run.phase ?? null, text: t.replace(ANSI, '').split('\n').slice(-Math.min(2000, lines)).join('\n') };
  }

  function close() { closed = true; clearTimeout(timer); for (const e of live.values()) { e.stopped = { reason: 'the dashboard stopped' }; e.stop(); } }
  poke(500);
  return Object.assign(ctl, { enqueue, tick: poke, action, status, logTail, close, config: () => config(root) });
}

// what a run tells its gate, so that two runs (and a session's own checks) never share a name: a gate that names
// images, containers, volumes, networks or ports derives them from OPENSPEC_CI_SLOT (or the checkout's folder)
export const runEnv = (run, slot) => ({ OPENSPEC_LOCAL_CI: '1', OPENSPEC_CI_RUN: String(run.id), OPENSPEC_CI_SLOT: slot, OPENSPEC_CI_REV: run.rev, ...(run.tmp ? { TMPDIR: run.tmp } : {}) });

// ---------------------------------------------------------------- the remote runner (a build Mac of offload.mjs)
// the steps as one shell script with markers ("# ── gate: …", "# ── gate exit 1"): the board follows the step, and the
// failed one is known. → the result, or { fallback } when no build Mac takes it (the run goes on here).
export function stepScript(cfg, env = {}) {
  const q = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
  const steps = [cfg.precheck && ['precheck', cfg.precheck], ['gate', cfg.gate]].filter(Boolean);
  const exp = Object.entries(env).filter(([k]) => k !== 'TMPDIR').map(([k, v]) => `export ${k}=${q(v)}; `).join('');
  return exp + steps.map(([name, cmd]) => `echo ${q(`# ── ${name}: ${cmd}`)}; ( ${cmd} ); c=$?; echo "# ── ${name} exit $c"; [ $c -eq 0 ] || exit $c`).join('; ') + '; exit 0';
}
export const offloadRunner = (offload) => async ({ root, run, cfg, write, phase, entry }) => {
  const dir = await worktree(root, 'remote', run.rev, write);
  let failed = null;
  const onData = (d) => {
    write(d);
    for (const m of String(d).matchAll(/^# ── (\w+)(?:: | exit (\d+))/gm)) { if (m[2] == null) phase(m[1]); else if (m[2] !== '0') failed = m[1]; }
  };
  await phase('upload');
  const r = await offload.runCommand({ root: dir, command: stepScript(cfg, runEnv(run, 'remote')), onData, entry, requires: cfg.requires });
  if (r.fallback) return { fallback: r.fallback };
  return { code: r.code, runner: 'remote', host: r.host, ...(r.code ? { failedPhase: failed } : {}) };
};

// ---------------------------------------------------------------- helpers: the worktree and the shell
export const worktreeDir = (root, slot) => path.join(path.dirname(root), `${path.basename(root)}.worktrees`, `local-ci${slot === 'local' ? '' : `-${slot}`}`);
// a detached worktree at the revision; build output that git ignores (target/, node_modules/) stays between runs
export async function worktree(root, slot, rev, write = () => {}) {
  const dir = worktreeDir(root, slot);
  if (!fs.existsSync(path.join(dir, '.git'))) {
    await fsp.mkdir(path.dirname(dir), { recursive: true });
    if (fs.existsSync(dir)) throw httpError(409, `${dir} exists but is no worktree.`);
    const r = await git(root, ['worktree', 'add', '--detach', dir, rev]);
    if (r.code) throw httpError(409, `git worktree add: ${r.err}`);
    write(`# worktree ${dir} (new)\n`);
  } else {
    const r = await git(dir, ['checkout', '--detach', '--force', rev]);
    if (r.code) throw httpError(409, `git checkout: ${r.err}`);
    await git(dir, ['clean', '-fdq']);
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
    const t = setTimeout(() => { write(`\n# local CI: timed out after ${Math.round(timeout / 60000)} min\n`); entry.stop(); }, timeout);
    p.stdout.on('data', write); p.stderr.on('data', write);
    p.on('error', (e) => { write(`\n# ${e.message}\n`); resolve(127); });
    // done when the shell ends: a child that keeps the output open (left running in the background) does not hold the
    // run; its last output still comes for 2 s, then the group is ended
    let done = false;
    const end = (code, sig) => { if (done) return; done = true; clearTimeout(t); kill('SIGKILL'); resolve(code ?? (sig ? 128 + (os.constants.signals[sig] ?? 15) : 1)); };
    p.on('exit', (code, sig) => { setTimeout(() => end(code, sig), 2000).unref(); });
    p.on('close', (code, sig) => end(code, sig));
  });
}
