// The milestone review on a staging branch (branch strategy "a branch per milestone, reviewed on staging"): a finished
// milestone's branch is merged into `staging` (or `staging-<name>`, one per parallel line in a worktree), a developer reviews
// everything staging has that main has not, in the dashboard, and either approves it (the dashboard merges it into main)
// or requests changes with a reason and comments on files and lines (a session plans a rework milestone from them).
//
// Nothing here touches a working tree that has local changes: the merge is made with plumbing (merge-tree, commit-tree,
// update-ref), and a checkout of the branch is only brought along when it is clean.
// The review state (draft comments, decisions) is kept in <git common dir>/openspec-dashboard/review.json: shared by
// all worktrees of the repository, not versioned. An approval writes its record into the repository as well
// (openspec/reviews/<milestone>.md, in the merge commit).
import { spawn } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import * as decisions from './decisions.mjs';
import { parseRoadmap, followUpOf, ensureFollowUp, completeFollowUp } from './roadmap.mjs';

const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'diff.external=', '-c', 'protocol.allow=never', '-c', 'core.quotePath=false', '--no-pager'];
const GIT_ENV = { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_ASKPASS: '', SSH_ASKPASS: '', GIT_EXTERNAL_DIFF: '' };
const SHA = /^[0-9a-f]{40,64}$/;
const BRANCH = /^staging(?:-[A-Za-z0-9._-]{1,60})?$/;
const MAX_OUT = 16 << 20;

function git(root, args, { input = null, env = null, max = MAX_OUT } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn('git', ['-C', root, ...GIT_SAFE, ...args], { env: { ...GIT_ENV, ...(env ?? {}) }, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] }); } catch (e) { return resolve({ code: -1, out: '', err: e.message }); }
    const out = [], err = []; let size = 0, cut = false;
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.stdout.on('data', (d) => { if (cut) return; size += d.length; if (size > max) { cut = true; child.kill('SIGKILL'); } else out.push(d); });
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: '', err: e.message }); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code: cut ? 0 : code ?? -1, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8').trim() || (!cut && code == null ? `git was stopped (${signal})` : ''), cut }); });
    if (input != null) child.stdin.end(input);
  });
}
const ok = async (root, args, opts) => { const r = await git(root, args, opts); if (r.code !== 0) throw Object.assign(new Error(`git ${args[0]}: ${r.err || 'failed'}`), { status: 500 }); return r.out; };
const httpError = (status, message) => Object.assign(new Error(message), { status });
// a question to git: one that was stopped (the timeout, a signal) or did not start said nothing, neither yes nor no
const noAnswer = (err) => Object.assign(httpError(503, `Git did not answer: ${err}`), { noAnswer: true });
const ask = async (root, args, opts) => { const r = await git(root, args, opts); if (r.code === -1) throw noAnswer(r.err); return r; };

// ---------------------------------------------------------------- branches and state
// the branch a review compares with and an approval merges into: main, or the branch the caller names (local-ci, when
// the full gate runs there: ci.mjs)
const TARGET = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/;
async function mainBranch(root, target = null) {
  if (target) return TARGET.test(target) && (await ask(root, ['rev-parse', '--verify', '-q', `refs/heads/${target}`])).code === 0 ? target : null;
  for (const b of ['main', 'master']) if ((await ask(root, ['rev-parse', '--verify', '-q', `refs/heads/${b}`])).code === 0) return b;
  return null;
}
async function stagingBranches(root) {
  const r = await ask(root, ['for-each-ref', '--format=%(refname:short)%00%(objectname)', 'refs/heads/staging', 'refs/heads/staging-*']);
  return r.code ? [] : r.out.split('\n').filter(Boolean).map((l) => { const [name, head] = l.split('\0'); return { name, head }; }).filter((b) => BRANCH.test(b.name));
}
async function commonDir(root) {
  const d = (await ok(root, ['rev-parse', '--git-common-dir'])).trim();
  if (!d) throw noAnswer('no output'); // never the project's folder
  return path.resolve(root, d);
}
async function stateFile(root) { return path.join(await commonDir(root), 'openspec-dashboard', 'review.json'); }
async function loadState(root) {
  const f = await stateFile(root); // what cannot be read is no empty state: the next save would write that over it
  const text = await fsp.readFile(f, 'utf8').catch((e) => { if (e.code !== 'ENOENT') throw e; return ''; });
  try { const s = JSON.parse(text); return s && typeof s === 'object' && s.branches ? s : { branches: {} }; } catch { return { branches: {} }; }
}
async function saveState(root, s) {
  const f = await stateFile(root);
  await fsp.mkdir(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(s, null, 1));
  await fsp.rename(tmp, f);
}
const branchState = (s, name) => (s.branches[name] ??= { comments: [], log: [] });

// the milestones a staging branch brings: its first-parent merges since main, "Milestone M3c …" (the skill's message)
// or a merge of milestone/m3c
function milestoneOfMerge(subject) {
  const m = subject.match(/^Milestone\s+(M\d+[a-z]?(?:\.\d+)?)\b/) ?? subject.match(/milestone\/(m\d+[a-z]?(?:\.\d+)?)\b/i);
  return m ? 'M' + m[1].slice(1) : null;
}
async function stagingMerges(root, main, head) {
  const r = await ask(root, ['log', '--first-parent', '--merges', '--reverse', '--format=%H%x00%P%x00%s', `${main}..${head}`]);
  return r.code ? [] : r.out.split('\n').filter(Boolean).map((l) => { const [h, p, s] = l.split('\0'); return { h, parents: p.split(' '), subject: s, milestone: milestoneOfMerge(s) }; });
}

// the decisions since the last approval: one review round after the other until it is approved
const sinceApproval = (log) => log.slice(log.findLastIndex((x) => x.decision === 'approve') + 1);

// the files that conflict when a staging branch is merged into main (or local-ci), as an approval would: nothing is
// written to a branch; remembered per pair of commits. null: git did not say it (it failed, or is too old), asked again
// next time
const conflictCache = new Map();
async function conflictsWith(root, mainHead, head) {
  const key = `${mainHead} ${head}`;
  if (!conflictCache.has(key)) {
    const r = await git(root, ['-c', 'core.quotePath=false', 'merge-tree', '--write-tree', '--no-messages', '--name-only', mainHead, head]);
    if ((r.code !== 0 && r.code !== 1) || !SHA.test(r.out.split('\n')[0].trim())) return null; // an answer starts with the tree
    if (conflictCache.size > 200) conflictCache.clear();
    conflictCache.set(key, r.code ? [...new Set(r.out.split('\n').slice(1).filter(Boolean))] : []);
  }
  return conflictCache.get(key);
}

// what the board needs on every scan: the staging branches with something to review, and their decision so far
export async function status(root, { target = null } = {}) {
  const branches = await stagingBranches(root);
  if (!branches.length) return null;
  const main = await mainBranch(root, target);
  if (!main) return null;
  const st = await loadState(root);
  const mainHead = (await ok(root, ['rev-parse', `refs/heads/${main}`])).trim();
  const out = [];
  for (const b of branches) {
    const ahead = Number((await ask(root, ['rev-list', '--count', `${main}..${b.head}`])).out.trim()) || 0;
    const bs = st.branches[b.name] ?? { comments: [], log: [] };
    const last = bs.log.at(-1);
    const merges = ahead ? await stagingMerges(root, main, b.head) : [];
    out.push({
      name: b.name, head: b.head, ahead,
      milestones: [...new Set(merges.map((m) => m.milestone).filter(Boolean))],
      state: !ahead ? 'none' : last?.head === b.head && last.decision === 'reject' ? 'changes-requested' : 'in-review',
      lastReject: sinceApproval(bs.log).filter((x) => x.decision === 'reject').map(({ at, by, reason, file, head }) => ({ at, by, reason, file, head })).at(-1) ?? null,
      approved: bs.log.filter((x) => x.decision === 'approve').map((x) => ({ milestones: x.milestones, at: x.at, by: x.by, merge: x.merge })),
      drafts: bs.comments.length,
      conflicts: ahead ? await conflictsWith(root, mainHead, b.head) : [],
    });
  }
  return { main, branches: out };
}

// every approval so far, also of staging branches that are gone (with a finished worktree)
export const approvals = async (root) => Object.values((await loadState(root)).branches).flatMap((b) => (b.log ?? []).filter((x) => x.decision === 'approve' && x.merge));

// was the work of a worktree (its milestone and head) approved and merged here? What was committed after that was not
export async function mergedHere(root, w) {
  if (!w.milestone || !w.head) return false;
  for (const a of await approvals(root)) if (a.milestones?.includes(w.milestone) && (await ask(root, ['merge-base', '--is-ancestor', w.head, a.head])).code === 0) return true;
  return false;
}

// what waits for a decision, for the project's card on the overview (from status()); not what was sent back
export const reviewsPending = (status) => (status?.branches ?? []).filter((b) => b.state === 'in-review')
  .map((b) => ({ branch: b.name, milestones: b.milestones ?? [], ahead: b.ahead, conflicts: b.conflicts?.length ?? 0 }));

// ---------------------------------------------------------------- the review: files, commits, comments
function parseNumstat(numstat, status) {
  const st = status.split('\n').filter(Boolean).map((l) => l.split('\t'));
  return numstat.split('\n').filter(Boolean).slice(0, 3000).map((l, i) => {
    const [a, d] = l.split('\t');
    const s = st[i] ?? [];
    const letter = (s[0] ?? 'M')[0];
    return { st: letter, path: s[2] ?? s[1] ?? l.split('\t').slice(2).join('\t'), from: letter === 'R' || letter === 'C' ? s[1] : null, add: a === '-' ? null : +a, del: d === '-' ? null : +d, bin: a === '-' };
  });
}
async function filesBetween(root, base, head) {
  const common = ['--no-ext-diff', '--no-textconv', '-M', '--no-color'];
  const [n, s] = await Promise.all([ok(root, ['diff', '--numstat', ...common, base, head, '--']), ok(root, ['diff', '--name-status', ...common, base, head, '--'])]);
  return parseNumstat(n, s);
}

export async function view(root, branch, { target = null } = {}) {
  const branches = await stagingBranches(root);
  if (!branches.length) throw httpError(404, 'There is no staging branch in this repository.');
  const b = branches.find((x) => x.name === branch) ?? branches[0];
  const main = await mainBranch(root, target);
  if (!main) throw httpError(409, target ? `There is no branch ${target}.` : 'There is no main (or master) branch.');
  const mainHead = (await ok(root, ['rev-parse', `refs/heads/${main}`])).trim();
  const base = (await ask(root, ['merge-base', mainHead, b.head])).out.trim();
  if (!SHA.test(base)) throw httpError(409, `${b.name} and ${main} have no common history.`);
  const merges = await stagingMerges(root, mainHead, b.head);
  // the ticket commits, step by step (merges left out), each with the milestone whose branch brought it
  const log = await ok(root, ['log', '--no-merges', '--reverse', '--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%s', `${mainHead}..${b.head}`]);
  const owner = new Map();
  for (const m of merges) {
    if (m.parents.length < 2 || !m.milestone) continue;
    const r = await ask(root, ['rev-list', '--no-merges', `${m.parents[0]}..${m.parents[1]}`]);
    for (const h of r.out.split('\n').filter(Boolean)) if (!owner.has(h)) owner.set(h, m.milestone);
  }
  const commits = log.split('\n').filter(Boolean).map((l) => { const [h, p, an, ae, at, s] = l.split('\0'); return { h, p: p.split(' ').filter(Boolean), an, ae, t: Number(at) * 1000, s, milestone: owner.get(h) ?? null }; });
  const files = await filesBetween(root, base, b.head);
  const st = await loadState(root);
  const bs = st.branches[b.name] ?? { comments: [], log: [] };
  const me = (await git(root, ['config', 'user.name'])).out.trim();
  const wt = await worktreeOf(root, `refs/heads/${main}`);
  return {
    branch: b.name, branches: branches.map((x) => x.name), main, mainHead, head: b.head, base,
    milestones: [...new Set(merges.map((m) => m.milestone).filter(Boolean))],
    commits, files, comments: bs.comments, log: bs.log, me, conflicts: await conflictsWith(root, mainHead, b.head),
    mainCheckout: wt ? { path: wt, clean: await isClean(wt) } : null,
  };
}

// one file of the review, side by side: rows of [kind, oldNo, newNo, oldText, newText, oldMarks, newMarks]; kind is
// ' ' (same), '-' (only before), '+' (only after) or '~' (changed: a removed and an added line paired up)
export async function file(root, { base, head, path: p, from }) {
  if (!SHA.test(String(base)) || !SHA.test(String(head))) throw httpError(400, 'Not a commit id.');
  if (typeof p !== 'string' || !p || p.includes('\0') || (from != null && (typeof from !== 'string' || from.includes('\0')))) throw httpError(400, 'No file.');
  const paths = from && from !== p ? [from, p] : [p];
  const r = await git(root, ['diff', '--no-ext-diff', '--no-textconv', '-M', '--no-color', '--unified=1000000', base, head, '--', ...paths.map((x) => `:(literal)${x}`)], { max: 8 << 20 });
  if (r.code !== 0) throw httpError(500, r.err || 'git diff failed');
  if (r.cut) return { path: p, big: true, rows: [] };
  if (!r.out || !/^@@ /m.test(r.out)) {
    // unchanged, only renamed or only its mode changed: the file as it is
    const t = await git(root, ['show', `${head}:${p}`], { max: 4 << 20 });
    if (t.code !== 0) return { path: p, rows: [] };
    if (t.out.includes('\0') || /^Binary files /m.test(r.out)) return { path: p, binary: true, rows: [] };
    return { path: p, from: from ?? null, same: true, rows: t.out.replace(/\n$/, '').split('\n').map((x, i) => [' ', i + 1, i + 1, x, x]) };
  }
  if (/^Binary files /m.test(r.out) || /^GIT binary patch/m.test(r.out)) return { path: p, binary: true, rows: [] };
  const rows = [];
  let o = 0, n = 0, dels = [], adds = [];
  const flush = () => {
    const k = Math.max(dels.length, adds.length);
    for (let i = 0; i < k; i++) {
      const d = dels[i], a = adds[i];
      if (d && a) { const [dm, am] = intraline(d[1], a[1]); rows.push(['~', d[0], a[0], d[1], a[1], dm, am]); }
      else if (d) rows.push(['-', d[0], null, d[1], null]);
      else rows.push(['+', null, a[0], null, a[1]]);
    }
    dels = []; adds = [];
  };
  let inHunk = false;
  for (const raw of r.out.split('\n')) {
    if (!inHunk) { const h = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/); if (h) { o = +h[1]; n = +h[2]; inHunk = true; } continue; }
    if (raw.startsWith('@@')) { flush(); const h = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/); if (h) { o = +h[1]; n = +h[2]; } continue; }
    if (rows.length > 40000) return { path: p, big: true, rows: [] };
    const t = raw.slice(1);
    if (raw.startsWith('-')) dels.push([o++, t]);
    else if (raw.startsWith('+')) adds.push([n++, t]);
    else if (raw.startsWith(' ')) { flush(); rows.push([' ', o++, n++, t, t]); }
    else if (raw.startsWith('\\')) continue;
  }
  flush();
  return { path: p, from: from ?? null, rows };
}

// the words that changed within a changed line: [start, end) ranges of both sides, from a token-level LCS; none when
// the lines have little in common (then the whole line is the change)
function intraline(a, b) {
  const tok = (s) => s.match(/\w+|\s+|[^\w\s]/g) ?? [];
  const x = tok(a), y = tok(b);
  if (x.length * y.length > 250000) return [null, null];
  const m = x.length, n = y.length;
  const L = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  let same = 0; for (let i = 0, j = 0; i < m && j < n;) { if (x[i] === y[j]) { same += x[i].length; i++; j++; } else if (L[i + 1][j] >= L[i][j + 1]) i++; else j++; }
  if (same < 0.3 * Math.max(a.length, b.length)) return [null, null];
  const ra = [], rb = [];
  let i = 0, j = 0, pa = 0, pb = 0;
  const mark = (r, s, e) => { if (e > s) { const l = r.at(-1); if (l && l[1] === s) l[1] = e; else r.push([s, e]); } };
  while (i < m || j < n) {
    if (i < m && j < n && x[i] === y[j]) { pa += x[i].length; pb += y[j].length; i++; j++; }
    else if (j >= n || (i < m && L[i + 1][j] >= L[i][j + 1])) { mark(ra, pa, pa + x[i].length); pa += x[i].length; i++; }
    else { mark(rb, pb, pb + y[j].length); pb += y[j].length; j++; }
  }
  return [ra, rb];
}

// comments: on a line (side "new" or "old", its number) or on a whole file; in the whole diff or in one commit
export async function comment(root, { branch, op, id, path: p, side, line, commit, text, by, quote }) {
  if (!BRANCH.test(String(branch))) throw httpError(400, 'Not a staging branch.');
  const st = await loadState(root);
  const bs = branchState(st, branch);
  if (op === 'remove') bs.comments = bs.comments.filter((c) => c.id !== id);
  else if (op === 'edit') {
    const c = bs.comments.find((x) => x.id === id);
    if (!c) throw httpError(404, 'No such comment.');
    if (!String(text ?? '').trim()) throw httpError(400, 'The comment is empty.');
    c.text = String(text).slice(0, 8000); c.at = Date.now();
  } else {
    if (typeof p !== 'string' || !p || p.length > 1000) throw httpError(400, 'No file.');
    if (!String(text ?? '').trim()) throw httpError(400, 'The comment is empty.');
    if (commit != null && !SHA.test(String(commit))) throw httpError(400, 'Not a commit id.');
    const ln = line == null ? null : Math.max(1, Math.floor(Number(line)) || 1);
    bs.comments.push({ id: crypto.randomBytes(6).toString('hex'), path: p, side: ln == null ? null : side === 'old' ? 'old' : 'new', line: ln, commit: commit ?? null, quote: quote == null ? null : String(quote).slice(0, 400), text: String(text).slice(0, 8000), by: String(by ?? '').slice(0, 100), at: Date.now() });
  }
  await saveState(root, st);
  return { comments: bs.comments };
}

// ---------------------------------------------------------------- the decision
const ref = (c, i) => `[${i + 1}] \`${c.path}\`${c.line ? ` line ${c.line}${c.side === 'old' ? ' (before)' : ''}` : ' (file)'}${c.commit ? ` in commit ${c.commit.slice(0, 10)}` : ''}`;
function recordMd({ title, decision, reason, comments, by, at, head, base, main, mainHead, files, commits }) {
  const when = new Date(at).toISOString().slice(0, 16).replace('T', ' ');
  const lines = [
    `## ${decision === 'approve' ? 'Approved' : 'Changes requested'}: ${title}`,
    '',
    `${by || 'A reviewer'}, ${when} UTC. Reviewed: \`${head.slice(0, 10)}\` against ${main} \`${mainHead.slice(0, 10)}\` (since \`${base.slice(0, 10)}\`), ${commits} commit${commits === 1 ? '' : 's'}, ${files} file${files === 1 ? '' : 's'}.`,
    '',
  ];
  if (reason) lines.push(decision === 'approve' ? '### Note' : '### Reason', '', reason.trim(), '');
  if (comments.length) {
    if (reason) lines.push(`The comments below belong to this ${decision === 'approve' ? 'note' : 'reason'}: ${comments.map((c, i) => `[${i + 1}]`).join(', ')}.`, '');
    lines.push('### Comments', '');
    comments.forEach((c, i) => {
      lines.push(`${ref(c, i)}${c.by && c.by !== by ? ` (${c.by})` : ''}:`, '');
      if (c.quote) lines.push('```', c.quote, '```', '');
      lines.push(c.text.trim().split('\n').map((x) => `> ${x}`).join('\n'), '');
    });
  }
  return lines.join('\n');
}

// milestones: what the branch brings, when its merges do not say it (the review of decisions: acceptedMerge)
export async function decide(root, { branch, head, decision, reason, by, milestoneTitles = {}, milestones = null, target = null }) {
  if (!BRANCH.test(String(branch))) throw httpError(400, 'Not a staging branch.');
  if (!SHA.test(String(head))) throw httpError(400, 'Not a commit id.');
  if (decision !== 'approve' && decision !== 'reject') throw httpError(400, 'Approve or reject.');
  reason = String(reason ?? '').trim().slice(0, 20000);
  if (decision === 'reject' && !reason) throw httpError(400, 'Say why: a reason is needed to request changes.');
  const v = await view(root, branch, { target });
  if (v.head !== head) throw httpError(409, `${branch} has new commits since you opened the review; reload it to review those too.`);
  if (!v.commits.length && !v.files.length) throw httpError(409, `${branch} has nothing that ${v.main} has not.`);
  const st = await loadState(root);
  const bs = branchState(st, branch);
  const at = Date.now();
  const ids = v.milestones.length ? v.milestones : milestones ?? [];
  const title = ids.length ? ids.map((x) => `${x}${milestoneTitles[x] ? ` "${milestoneTitles[x]}"` : ''}`).join(', ') : `${branch} (${v.commits.length} commits)`;
  const md = recordMd({ title, decision, reason, comments: bs.comments, by, at, head, base: v.base, main: v.main, mainHead: v.mainHead, files: v.files.length, commits: v.commits.length });
  const entry = { decision, at, by: String(by ?? '').slice(0, 100), head, base: v.base, main: v.mainHead, milestones: ids, reason, comments: bs.comments };

  if (decision === 'reject') {
    // the feedback as one file, for the session that plans and does the rework milestone
    const dir = path.join(await commonDir(root), 'openspec-dashboard', 'reviews');
    await fsp.mkdir(dir, { recursive: true });
    const n = bs.log.filter((x) => x.decision === 'reject').length + 1;
    const f = path.join(dir, `${(ids[0] ?? branch).replace(/[^\w.-]+/g, '-')}-${n}.md`);
    await fsp.writeFile(f, `# Review of ${title}\n\n${md}`);
    entry.file = f; entry.md = md;
    bs.log.push(entry); bs.comments = [];
    await saveState(root, st);
    return { decision, file: f, record: md };
  }

  // approve: staging (exactly the reviewed commit) into main, with the review record, as a merge commit
  const mainRef = `refs/heads/${v.main}`;
  const wt = await worktreeOf(root, mainRef);
  if (wt && !(await isClean(wt))) throw httpError(409, `${v.main} is checked out in ${wt} with uncommitted changes; commit or stash them first, then approve again.`);
  const mt = await git(root, ['merge-tree', '--write-tree', '--no-messages', v.mainHead, head]);
  if (mt.code > 1 || mt.code < 0) throw httpError(500, `git merge-tree: ${mt.err.split('\n')[0] || 'failed'}`);
  if (mt.code) throw httpError(409, `${branch} does not merge cleanly into ${v.main} (a conflict). Merge ${v.main} into ${branch} first, then review again.`);
  const tree = mt.out.split('\n')[0].trim();
  const recPath = `openspec/reviews/${(ids[0] ?? branch).replace(/[^\w.-]+/g, '-')}.md`;
  const prev = await ask(root, ['show', `${head}:${recPath}`]);
  // the record: what the rework session committed already (the rejections), else the rejections of this round, then the approval
  const content = prev.code === 0 ? `${prev.out.replace(/\s*$/, '')}\n\n${md}` : `# Review of ${title}\n\n${sinceApproval(bs.log).filter((x) => x.md).map((x) => `${x.md}\n`).join('')}${md}`;
  const idx = path.join(os.tmpdir(), `osd-review-${process.pid}-${crypto.randomBytes(4).toString('hex')}.idx`);
  let commit;
  try {
    const env = { GIT_INDEX_FILE: idx };
    await ok(root, ['read-tree', tree], { env });
    const blob = (await ok(root, ['hash-object', '-w', '--stdin'], { input: content })).trim();
    await ok(root, ['update-index', '--add', '--cacheinfo', `100644,${blob},${recPath}`], { env });
    const tree2 = (await ok(root, ['write-tree'], { env })).trim();
    const msg = `Approve ${title}: merge ${branch} into ${v.main}\n\n${reason ? `${reason}\n\n` : ''}Review record: ${recPath}\nReviewed-by: ${entry.by || 'a reviewer'}\n`;
    const c = await git(root, ['commit-tree', tree2, '-p', v.mainHead, '-p', head, '-F', '-'], { input: msg });
    if (c.code !== 0) throw httpError(500, `git commit-tree: ${c.err || 'failed'} (is user.name and user.email set for this repository?)`);
    commit = c.out.trim();
  } finally { await fsp.rm(idx, { force: true }); }
  await moveBranch(root, mainRef, commit, v.mainHead, wt, 'approve the milestone review');
  // staging follows when nothing came after the reviewed commit (a fast-forward), so it holds the record too
  const stRef = `refs/heads/${branch}`;
  let stagingMoved = false;
  try { // the approval is made: nothing here may keep it from being recorded
    const stWt = await worktreeOf(root, stRef);
    if ((await git(root, ['rev-parse', stRef])).out.trim() === head && (!stWt || (await isClean(stWt)))) { await moveBranch(root, stRef, commit, head, stWt, 'fast-forward to the approved merge'); stagingMoved = true; }
  } catch { /* staging stays */ }
  entry.merge = commit; entry.record = recPath;
  bs.log.push(entry); bs.comments = [];
  await saveState(root, st);
  return { decision, merge: commit, record: recPath, main: v.main, stagingMoved, milestones: ids };
}

// ---------------------------------------------------------------- the accepted decisions of a milestone
// Everything in openspec/decisions/<file>.md is reviewed and what is new was accepted: no ticket comes out of it whose
// commit would take the review along, so it gets a commit of its own on the checked-out staging branch (acceptedMerge
// brings it on), or on main in a project without staging and local CI (direct). Only this review: what else is not committed there (other drafts, other lines of the
// roadmap) stays as it is. Null: nothing to commit, or a rejection whose tickets take it along; { left }: why not.
export async function commitAccepted(root, file, { direct = false } = {}) {
  const staged = (await stagingBranches(root)).length > 0;
  if (!staged && !direct) return null;
  const rel = `openspec/decisions/${file}.md`, rm = 'openspec/roadmap.md';
  const now = await fsp.readFile(path.join(root, rel), 'utf8');
  const before = await ask(root, ['show', `HEAD:./${rel}`]);
  if (before.code !== 0 || before.out === now) return null;
  const old = new Map(decisions.parse(before.out).map((x) => [x.id, x.status])), items = decisions.parse(now);
  const fresh = items.filter((x) => x.status !== old.get(x.id));
  if (!fresh.length || items.some(decisions.isPending) || fresh.some((x) => x.status !== 'accepted')) return null;
  const branch = (await ask(root, ['symbolic-ref', '-q', '--short', 'HEAD'])).out.trim();
  const want = staged ? 'staging' : await mainBranch(root);
  if (staged ? !BRANCH.test(branch) : !want || branch !== want) return { left: `${branch || 'no branch'} is checked out, not ${want ?? 'main'}` };
  if ((await ask(root, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'])).code === 0) return { left: 'a merge is being made there' };
  if ((await ok(root, ['rev-parse', '--show-prefix'])).trim()) return { left: 'the project is a folder of a larger repository' };
  if ((await ask(root, ['diff', '--cached', '--quiet', 'HEAD', '--', rel, rm])).code !== 0) return { left: 'changes of these files are staged' };
  const files = [[rel, now]];
  // the roadmap of the last commit with the follow-up milestone completed, as the working tree has it
  const plan = await fsp.readFile(path.join(root, rm), 'utf8').catch(() => ''), m = followUpOf(parseRoadmap(plan).milestones, file);
  if (m?.status === 'complete') {
    const was = await ask(root, ['show', `HEAD:${rm}`]);
    const md = was.code === 0 ? completeFollowUp(ensureFollowUp(was.out, file)?.md ?? was.out, file) : null;
    if (md && md !== was.out) files.push([rm, md]);
  }
  const head = (await ok(root, ['rev-parse', 'HEAD'])).trim(), ids = fresh.map((x) => x.id);
  const what = `decision${ids.length === 1 ? '' : 's'} ${ids.length > 2 ? `${ids.slice(0, -1).join(', ')} and ${ids.at(-1)}` : ids.join(' and ')} accepted`;
  const msg = files.length > 1 ? `${m.id} "${m.title}" is complete: ${what}\n` : `Review of ${file}: ${what}\n`;
  const idx = path.join(os.tmpdir(), `osd-review-${process.pid}-${crypto.randomBytes(4).toString('hex')}.idx`), env = { GIT_INDEX_FILE: idx };
  const info = [];
  let commit;
  try {
    await ok(root, ['read-tree', head], { env });
    for (const [p, text] of files) info.push('--cacheinfo', `100644,${(await ok(root, ['hash-object', '-w', '--stdin', '--path', p], { input: text })).trim()},${p}`);
    await ok(root, ['update-index', ...info], { env });
    const tree = (await ok(root, ['write-tree'], { env })).trim();
    const c = await git(root, ['commit-tree', tree, '-p', head, '-F', '-'], { input: msg });
    if (c.code !== 0) return { left: `git commit-tree: ${c.err || 'failed'}` };
    commit = c.out.trim();
  } finally { await fsp.rm(idx, { force: true }); }
  const ref = `refs/heads/${branch}`;
  if ((await git(root, ['update-ref', '-m', 'openspec-dashboard: the accepted decisions', ref, commit, head])).code !== 0) return { left: `${branch} moved meanwhile` };
  // the index follows for these files only; the working tree has them already
  const r = await git(root, ['update-index', ...info]);
  if (r.code !== 0) {
    await git(root, ['update-ref', '-m', 'openspec-dashboard: undo', ref, head, commit]);
    return { left: r.err || 'the index is in use' };
  }
  return { commit, branch, ...(files.length > 1 ? { milestone: m.id } : {}), ...(staged ? {} : { merged: branch }) };
}
// Accepting everything was the approval: that commit goes where an approved milestone goes, unless staging has something
// else that still waits for its review. { merge, main, milestones } or { waits }: why it waits for the approval.
export async function acceptedMerge(root, { commit, branch, milestone = null }, { target = null, milestoneTitles = {} } = {}) {
  const main = await mainBranch(root, target);
  if (!main) return { waits: 'there is no main branch' };
  const more = (await ask(root, ['rev-list', '--count', `${main}..${commit}^`])).out.trim();
  if (more !== '0') return { waits: `${branch} has other work to review` };
  const by = (await git(root, ['config', 'user.name'])).out.trim();
  try { return await decide(root, { branch, head: commit, decision: 'approve', reason: 'All decisions were accepted.', by, milestones: milestone ? [milestone] : null, milestoneTitles, target }); }
  catch (e) { return { waits: e.message }; }
}

// A staging branch that brings nothing but .md files in openspec/ (plans, decisions, specs) needs no review by hand: it is
// approved like one. b: its entry of status(). Not when the user has comments on it or sent it back, and not with a
// conflict. No renames: code that became .md counts as code that is gone. null: it waits for its review.
export async function autoApprove(root, b, { target = null, milestoneTitles = {} } = {}) {
  if (b.state !== 'in-review' || b.drafts || b.lastReject || !b.conflicts || b.conflicts.length) return null;
  const main = await mainBranch(root, target);
  if (!main) return null;
  const r = await git(root, ['diff', '--name-only', '--no-renames', '-z', `refs/heads/${main}...${b.head}`]), files = r.out.split('\0').filter(Boolean);
  if (r.code !== 0 || !files.length || !files.every((f) => /^openspec\/.*\.md$/i.test(f))) return null;
  const by = (await git(root, ['config', 'user.name'])).out.trim();
  return decide(root, { branch: b.name, head: b.head, decision: 'approve', reason: 'Approved by the dashboard: only .md files in openspec/ changed.', by, milestoneTitles, target });
}

// ---------------------------------------------------------------- moving a branch, and its checkout if there is one
async function worktreeOf(root, refName) {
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
async function moveBranch(root, refName, to, from, wt, why) {
  const u = await git(root, ['update-ref', '-m', `openspec-dashboard: ${why}`, refName, to, from]);
  if (u.code === -1) throw noAnswer(u.err);
  if (u.code !== 0) throw httpError(409, `${refName.replace('refs/heads/', '')} moved meanwhile; reload and try again.`);
  if (!wt) return;
  // the checked-out branch moved: bring its index and files along (refuses where a local file is in the way)
  const r = await git(wt, ['read-tree', '-u', '-m', from, to]);
  if (r.code !== 0) {
    await git(root, ['update-ref', '-m', 'openspec-dashboard: undo', refName, from, to]);
    throw httpError(409, `Could not update the checkout in ${wt}: ${r.err || 'failed'}; nothing was changed.`);
  }
}
