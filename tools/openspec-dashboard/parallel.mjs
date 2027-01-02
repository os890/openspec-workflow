// Parallel milestones in git worktrees. While a milestone is in progress (in the main checkout or in a worktree), ▶ on
// another one starts it in a worktree of its own: <project>.worktrees/<id> on the branch milestone/<id>, from main.
// Before that, a collision check compares what the new milestone will change with what the running ones changed and
// still plan (hard prerequisites, specs, files, areas), so merges stay rare; the developer sees the causes and either
// picks another milestone or accepts the merge risk. A parallel line ends on its own staging branch (staging-<id>; git cannot have staging and staging/<id> side by side),
// reviewed and merged into main by the dashboard (review.mjs).
// The lines are recorded in <git common dir>/openspec-dashboard/parallel.json (shared by all worktrees).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';

const GIT_SAFE = ['-c', 'core.fsmonitor=false', '-c', 'core.pager=cat', '-c', 'core.quotePath=false', '--no-pager'];
const GIT_ENV = { ...process.env, GIT_PAGER: 'cat', PAGER: 'cat', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS: '' };
function git(root, args, max = 8 << 20) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn('git', ['-C', root, ...GIT_SAFE, ...args], { env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { return resolve({ code: -1, out: '', err: e.message }); }
    const out = [], err = []; let size = 0;
    const timer = setTimeout(() => child.kill('SIGKILL'), 60000);
    child.stdout.on('data', (d) => { size += d.length; if (size <= max) out.push(d); });
    child.stderr.on('data', (d) => err.push(d));
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, out: '', err: e.message }); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code: code ?? -1, out: Buffer.concat(out).toString('utf8'), err: Buffer.concat(err).toString('utf8').trim() || (code == null ? `git was stopped (${signal})` : '') }); });
  });
}
const httpError = (status, message) => Object.assign(new Error(message), { status });
// a question to git: one that was stopped (the timeout, a signal) or did not start said nothing, neither yes nor no
const noAnswer = (err) => Object.assign(httpError(503, `Git did not answer: ${err}`), { noAnswer: true });
const ask = async (root, args, opts) => { const r = await git(root, args, opts); if (r.code === -1) throw noAnswer(r.err); return r; };
const MS_ID = /^M\d+[a-z]?(?:\.\d+)?$/;
const lower = (id) => id.toLowerCase();

async function commonDir(root) {
  const r = await ask(root, ['rev-parse', '--git-common-dir']), d = r.out.trim();
  if (r.code) throw httpError(409, 'Not a git repository.');
  if (!d) throw noAnswer('no output'); // never the project's folder
  return path.resolve(root, d);
}
async function loadLines(root) {
  const f = path.join(await commonDir(root), 'openspec-dashboard', 'parallel.json'); // what cannot be read is no empty list
  const text = await fsp.readFile(f, 'utf8').catch((e) => { if (e.code !== 'ENOENT') throw e; return ''; });
  try { const j = JSON.parse(text); return Array.isArray(j.lines) ? j : { lines: [] }; } catch { return { lines: [] }; }
}
async function saveLines(root, s) {
  const f = path.join(await commonDir(root), 'openspec-dashboard', 'parallel.json');
  await fsp.mkdir(path.dirname(f), { recursive: true });
  await fsp.writeFile(`${f}.tmp`, JSON.stringify(s, null, 1));
  await fsp.rename(`${f}.tmp`, f);
}
export async function mainBranch(root) {
  for (const b of ['main', 'master']) if ((await ask(root, ['rev-parse', '--verify', '-q', `refs/heads/${b}`])).code === 0) return b;
  return null;
}
// the worktrees besides the main checkout, with the milestone their branch names (milestone/<id>, staging-<id>)
export async function worktrees(root) {
  const r = await ask(root, ['worktree', 'list', '--porcelain']);
  if (r.code) return [];
  const out = []; let cur = null;
  for (const l of [...r.out.split('\n'), '']) {
    if (l.startsWith('worktree ')) cur = { path: l.slice(9), branch: null, head: null };
    else if (cur && l.startsWith('HEAD ')) cur.head = l.slice(5);
    else if (cur && l.startsWith('branch ')) cur.branch = l.slice(7).replace(/^refs\/heads\//, '');
    else if (cur && l === '') { out.push(cur); cur = null; }
  }
  const lines = (await loadLines(root)).lines;
  const recOf = (w) => lines.find((x) => path.resolve(x.dir) === path.resolve(w.path));
  // one without a branch is no line: the local CI's (ci.mjs), or the copy that a ticket's review agents read; unless it is
  // recorded as one (in the middle of a rebase)
  return out.slice(1).filter((w) => w.branch || recOf(w)).map((w) => {
    const rec = recOf(w);
    const m = w.branch?.match(/^(?:milestone\/|staging-)(m\d+[a-z]?(?:\.\d+)?)$/i);
    return { ...w, milestone: rec?.milestone ?? (m ? 'M' + m[1].slice(1) : null), line: rec ?? null };
  });
}
// the line a worktree project belongs to (its record), or null
export async function lineOf(dir) {
  const lines = (await loadLines(dir).catch(() => ({ lines: [] }))).lines;
  let real = dir; try { real = fs.realpathSync(dir); } catch { /* gone */ }
  return lines.find((x) => { let d = x.dir; try { d = fs.realpathSync(x.dir); } catch { /* gone */ } return d === real; }) ?? null;
}

// ---------------------------------------------------------------- what a milestone will touch
const NOT_STARTED = new Set(['proposed', 'missing', 'idea', 'parking']);
const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
// the texts that describe a row's work: its backlog draft, or its change's proposal, design and tasks
function rowTexts(root, c) {
  const os = path.join(root, 'openspec');
  if (c.location === 'archive') return '';
  if (c.location === 'active') return ['proposal.md', 'design.md', 'tasks.md'].map((f) => read(path.join(os, 'changes', c.name, f))).join('\n');
  return read(path.join(os, 'backlog', `${c.name}.md`));
}
// capabilities: the backticked names in a "Capabilities" section, and the spec deltas of a started change
function capabilitiesOf(root, c, text) {
  const caps = new Set();
  const sec = text.match(/^##\s+Capabilities[\s\S]*?(?=^##\s+(?!#)|$(?![\s\S]))/m)?.[0] ?? '';
  for (const m of sec.matchAll(/`([a-z0-9][a-z0-9-]*(?:\/[a-z0-9][a-z0-9-]*)*)`/g)) if (m[1].length >= 3) caps.add(m[1]);
  if (c.location === 'active') for (const d of specDirs(path.join(root, 'openspec', 'changes', c.name, 'specs'))) caps.add(d);
  return caps;
}
// the capabilities below a specs folder: the folders that hold a spec.md ("tasks/task-list")
function specDirs(dir, rel = '') {
  const out = [];
  let es = []; try { es = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of es) {
    if (e.isFile() && e.name === 'spec.md' && rel) out.push(rel);
    else if (e.isDirectory()) out.push(...specDirs(dir, rel ? `${rel}/${e.name}` : e.name));
  }
  return out;
}
// two capabilities meet when they are the same or one holds the other ("tasks" and "tasks/task-list")
const capsMeet = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
const CODE_EXT = /\.(java|kt|scala|groovy|ts|tsx|js|jsx|mjs|cjs|vue|svelte|py|go|rs|rb|php|cs|swift|blood|c|h|cpp|sql|xml|ya?ml|json|toml|properties|gradle|html|css|scss|sh)$/i;
const SHARED = (f) => f.startsWith('openspec/') || /^(CLAUDE|AGENTS|README)\.md$/i.test(path.basename(f)) || /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(f);
// the files a text names: paths in backticks, and class or component names that match a file of the repository
function filesNamed(text, index) {
  const out = new Set();
  for (const m of text.matchAll(/`([^`\s]{2,200})`/g)) {
    let t = m[1].replace(/^\.\//, '').replace(/[:#]\d+(?:-\d+)?$/, '').replace(/[),.;]+$/, '');
    if (t.includes('/') && (CODE_EXT.test(t) || t.endsWith('/'))) { for (const f of index.byPath(t)) out.add(f); continue; }
    if (CODE_EXT.test(t)) { for (const f of index.byName(path.basename(t))) out.add(f); continue; }
    const id = t.match(/^([A-Z][A-Za-z0-9]{3,})(?:[.#(].*)?$/)?.[1];
    if (id) for (const f of index.byStem(id)) out.add(f);
  }
  return [...out].filter((f) => !SHARED(f));
}
async function fileIndex(root) {
  const r = await ask(root, ['ls-files'], 32 << 20);
  if (r.code) throw httpError(500, `git ls-files: ${r.err}`); // no files would mean no collisions
  const files = r.out.split('\n').filter(Boolean);
  const byName = new Map(), byStem = new Map();
  for (const f of files) {
    const b = path.basename(f), s = b.replace(/\.[^.]+$/, '');
    (byName.get(b) ?? byName.set(b, []).get(b)).push(f);
    (byStem.get(s) ?? byStem.set(s, []).get(s)).push(f);
  }
  return {
    byName: (b) => byName.get(b) ?? [],
    byStem: (s) => (byStem.get(s) ?? []).filter((f) => CODE_EXT.test(f)),
    byPath: (p) => p.endsWith('/') ? files.filter((f) => f.startsWith(p) || f.includes('/' + p)).slice(0, 50) : files.filter((f) => f === p || f.endsWith('/' + p)),
  };
}
const areasOf = (c) => new Set(String(c.context ?? '').split(/[,;/]/).map((x) => x.trim().toLowerCase()).filter((x) => x && x !== '—' && x !== '-'));

// a milestone is in progress when it is not finished and one of its rows has started or is done
const inProgress = (changes, id) => { const cs = changes.filter((c) => c.milestone === id); return cs.some((c) => c.status !== 'archived') && cs.some((c) => !NOT_STARTED.has(c.status)); };
// the milestones in progress: in the main checkout (one has started or done tickets and is not finished), and in the
// worktrees (their milestone)
// (a worktree whose work is all in `from`, where new work starts, e.g. approved into local-ci, is none any more)
async function runningLines(root, state, candidate, from) {
  const ms = state.milestones ?? [], changes = state.changes ?? [];
  const cur = (await ask(root, ['rev-parse', '--abbrev-ref', 'HEAD'])).out.trim();
  const out = [];
  for (const m of ms) {
    if (m.id === candidate || !inProgress(changes, m.id)) continue;
    out.push({ milestone: m.id, title: m.title, where: 'main checkout', dir: root, branch: cur });
  }
  for (const w of await worktrees(root)) {
    if (!w.milestone || w.milestone === candidate || out.some((x) => x.milestone === w.milestone)) continue;
    if ((await isDone(root, w, from)) && !(await ask(w.path, ['status', '--porcelain'])).out.trim()) continue;
    out.push({ milestone: w.milestone, title: ms.find((m) => m.id === w.milestone)?.title ?? '', where: 'worktree', dir: w.path, branch: w.branch });
  }
  return out;
}

// what changed on a line so far: its branch against main (or local-ci, where new work starts), and the files changed but not committed in its folder
async function changedOn(line, main) {
  const files = new Set();
  if (line.branch && line.branch !== main && line.branch !== 'HEAD') {
    const r = await ask(line.dir, ['diff', '--name-only', `${main}...${line.branch}`]);
    for (const f of r.out.split('\n').filter(Boolean)) files.add(f);
  }
  const st = await ask(line.dir, ['status', '--porcelain', '--untracked-files=all']);
  for (const l of st.out.split('\n').filter(Boolean)) files.add(l.slice(3).split(' -> ').pop());
  return files;
}

// the collision check: the causes that could make the merge of the two lines hard; "high" and "medium" warn
// from: the branch a new worktree starts from (local-ci with local CI, else main)
export async function check(root, state, candidate, { from = null } = {}) {
  const ms = state.milestones ?? [], changes = state.changes ?? [];
  const m = ms.find((x) => x.id === candidate);
  if (!m) throw httpError(404, `No milestone ${candidate}.`);
  const main = await mainBranch(root);
  if (!main) throw httpError(409, 'There is no main (or master) branch.');
  from ??= main;
  const running = await runningLines(root, state, candidate, from), mainBusy = running.some((x) => x.where === 'main checkout');
  const mine = changes.filter((c) => c.milestone === candidate && c.status !== 'archived');
  const index = await fileIndex(root);
  const causes = [];
  const add = (level, kind, text, items = []) => causes.push({ level, kind, text, items: [...items].slice(0, 30) });
  // a worktree starts from that branch: its rows must be there (in the main checkout, when that is free, they are)
  const roadmapThere = mainBusy ? (await ask(root, ['show', `${from}:openspec/roadmap.md`])).out : '';
  const missing = mainBusy ? mine.filter((c) => !roadmapThere.includes(`\`${c.name}\``)) : [];
  if (missing.length) add('high', 'base', `${missing.length === 1 ? 'A row' : `${missing.length} rows`} of ${candidate} ${missing.length === 1 ? 'is' : 'are'} not on ${from} yet, where the worktree starts: ${from === main ? `commit the planning to ${main}` : `approve the planning into ${from}`} first.`, missing.map((c) => `#${c.order} ${c.name}`));
  const myText = new Map(mine.map((c) => [c, rowTexts(root, c)]));
  const myCaps = new Set(), myFiles = new Set(), myAreas = new Set();
  for (const [c, t] of myText) { capabilitiesOf(root, c, t).forEach((x) => myCaps.add(x)); filesNamed(t, index).forEach((x) => myFiles.add(x)); areasOf(c).forEach((x) => myAreas.add(x)); }
  for (const line of running) {
    const theirs = changes.filter((c) => c.milestone === line.milestone);
    const open = theirs.filter((c) => c.status !== 'archived');
    const tag = `${line.milestone} (${line.where === 'worktree' ? `worktree ${path.basename(line.dir)}` : line.where}, ${line.branch})`;
    // a hard prerequisite of one of its rows is still open on the other line
    const byOrder = new Map(changes.map((c) => [c.order, c]));
    const blocked = mine.flatMap((c) => c.dependsOn.map((o) => byOrder.get(o)).filter((d) => d && d.milestone === line.milestone && d.status !== 'archived').map((d) => `#${c.order} ${c.name} needs #${d.order} ${d.name}`));
    if (blocked.length) add('high', 'depends', `${candidate} depends on rows of ${tag} that are not done.`, blocked);
    const soft = mine.flatMap((c) => c.softDependsOn.map((o) => byOrder.get(o)).filter((d) => d && d.milestone === line.milestone && d.status !== 'archived').map((d) => `#${c.order} ${c.name} builds on #${d.order} ${d.name} (soft)`));
    if (soft.length) add('medium', 'depends', `${candidate} builds on rows of ${tag} that are not done (soft prerequisites).`, soft);
    // specs: both change the same capability
    const theirCaps = new Set();
    for (const c of open) capabilitiesOf(root, c, rowTexts(root, c)).forEach((x) => theirCaps.add(x));
    const done = await changedOn(line, from);
    for (const f of done) { const s = f.match(/^openspec\/(?:specs|changes\/(?:archive\/)?[^/]+\/specs)\/(.+)\/spec\.md$/); if (s) theirCaps.add(s[1]); }
    const capHits = [...myCaps].filter((x) => [...theirCaps].some((y) => capsMeet(x, y)));
    if (capHits.length) add('high', 'specs', `Both change the same spec${capHits.length === 1 ? '' : 's'}: the requirements and the code behind them collide.`, capHits.map((x) => `openspec/specs/${x}`));
    // files: what the other line changed already, and what it still plans
    const doneHits = [...myFiles].filter((f) => done.has(f));
    if (doneHits.length) add('high', 'files', `${candidate} plans to change files that ${tag} has changed already.`, doneHits);
    const planned = new Set();
    for (const c of open) filesNamed(rowTexts(root, c), index).forEach((x) => planned.add(x));
    const planHits = [...myFiles].filter((f) => planned.has(f) && !done.has(f));
    if (planHits.length) add('medium', 'files', `Both plan to change the same files.`, planHits);
    // areas of the roadmap
    const theirAreas = new Set(); open.forEach((c) => areasOf(c).forEach((x) => theirAreas.add(x)));
    const all = myAreas.has('all') || theirAreas.has('all');
    const areaHits = all ? ['all'] : [...myAreas].filter((x) => theirAreas.has(x));
    if (areaHits.length) add('medium', 'areas', all ? `A row of one of them touches every area ("all"), e.g. a closing row.` : `Both work in the same area${areaHits.length === 1 ? '' : 's'} of the roadmap.`, areaHits);
  }
  const level = causes.some((c) => c.level === 'high') ? 'high' : causes.length ? 'medium' : 'none';
  // here: the milestone is the one the main checkout works on; mainBusy: the main checkout works on another one
  const here = inProgress(changes, candidate);
  return { milestone: candidate, title: m.title, main, from, running, here, mainBusy, level, causes, files: [...myFiles].slice(0, 60), capabilities: [...myCaps], checkedAt: Date.now() };
}

// ---------------------------------------------------------------- creating and removing a worktree
export const dirFor = (root, id) => path.join(path.dirname(root), `${path.basename(root)}.worktrees`, lower(id));
// from: the branch it starts from (main; local-ci for the fix milestone of a red full gate: ci.mjs)
export async function create(root, state, { milestone, accepted = null, check: result, from = null }) {
  if (!MS_ID.test(String(milestone))) throw httpError(400, 'Not a milestone id.');
  if (from != null && !/^[A-Za-z0-9][A-Za-z0-9._-]{0,60}$/.test(from)) throw httpError(400, 'Not a branch name.');
  const main = from ?? await mainBranch(root);
  const dir = dirFor(root, milestone), branch = `milestone/${lower(milestone)}`, target = `staging-${lower(milestone)}`;
  const s = await loadLines(root);
  const have = (await worktrees(root)).find((w) => w.milestone === milestone);
  if (have) return { dir: have.path, branch: have.branch, existed: true, line: have.line };
  if (fs.existsSync(dir)) throw httpError(409, `${dir} exists already but is no worktree of this repository.`);
  await fsp.mkdir(path.dirname(dir), { recursive: true });
  const exists = (await ask(root, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).code === 0;
  const baseHead = (await ask(root, ['rev-parse', `refs/heads/${main}`])).out.trim(); // before the worktree is there
  const r = await git(root, exists ? ['worktree', 'add', dir, branch] : ['worktree', 'add', '-b', branch, dir, main]);
  if (r.code) throw httpError(409, `git worktree add: ${r.err || 'failed'}`);
  // what Claude Code and the dashboard need in the new folder and git does not carry: the local settings (the hook)
  for (const f of ['.claude/settings.local.json']) {
    const from = path.join(root, f), to = path.join(dir, f);
    if (fs.existsSync(from) && !fs.existsSync(to)) { await fsp.mkdir(path.dirname(to), { recursive: true }); await fsp.copyFile(from, to); }
  }
  const line = {
    milestone, dir, branch, base: main, baseHead, target, at: Date.now(),
    others: (result?.running ?? []).map((x) => ({ milestone: x.milestone, where: x.where, dir: x.dir, branch: x.branch })),
    level: result?.level ?? 'none', accepted: accepted ? { at: Date.now(), by: String(accepted.by ?? '').slice(0, 100), causes: (result?.causes ?? []).map((c) => c.text) } : null,
  };
  s.lines = s.lines.filter((x) => x.milestone !== milestone).concat(line);
  await saveLines(root, s);
  return { dir, branch, existed: false, line };
}
// The next milestone in the worktree of an earlier one, so that its session (which knows the work) goes on with it: for
// the fix of a fix that was red. Its folder gets the new branch from `from` and its line the new milestone. null when the
// folder is not free for that: changes that are not committed, or work that is not in `from` yet
export async function next(root, { after, milestone, from }) {
  if (!MS_ID.test(String(milestone))) throw httpError(400, 'Not a milestone id.');
  const w = (await worktrees(root)).find((x) => x.milestone === after);
  if (!w?.line || w.branch !== w.line.branch) return null;
  const st = await ask(w.path, ['status', '--porcelain']);
  if (st.code || st.out.trim()) return null;
  if ((await ask(root, ['merge-base', '--is-ancestor', w.head, `refs/heads/${from}`])).code) return null;
  const baseHead = (await ask(root, ['rev-parse', `refs/heads/${from}`])).out.trim();
  const branch = `milestone/${lower(milestone)}`;
  if ((await ask(w.path, ['switch', '-q', '--no-track', '-c', branch, `refs/heads/${from}`])).code) return null;
  const s = await loadLines(root), { milestone: was, earlier = [], ...rec } = w.line;
  const line = { ...rec, milestone, branch, base: from, baseHead, target: `staging-${lower(milestone)}`, at: Date.now(), earlier: [...earlier, was] };
  s.lines = s.lines.filter((x) => x.milestone !== was && x.milestone !== milestone).concat(line);
  await saveLines(root, s);
  return { dir: w.path, branch, existed: true, line };
}
// a line is done when it has work of its own (commits since its start) and that work is in main
export async function isDone(root, w, main) {
  if (!w.head || !main) return false;
  const start = w.line?.baseHead ?? (await ask(root, ['rev-parse', `refs/heads/${main}`])).out.trim();
  if (w.head === start) return false; // nothing done yet
  return (await ask(root, ['merge-base', '--is-ancestor', w.head, main])).code === 0;
}
// remove a worktree whose work is in main: clean, and its branch merged; its branches go too (merged ones only)
export async function remove(root, milestone) {
  const w = (await worktrees(root)).find((x) => x.milestone === milestone);
  if (!w) throw httpError(404, `No worktree for ${milestone}.`);
  const main = await mainBranch(root);
  const dirty = (await ask(w.path, ['status', '--porcelain'])).out.trim();
  if (dirty) throw httpError(409, `The worktree has uncommitted changes:\n${dirty.split('\n').slice(0, 8).join('\n')}`);
  if (!(await isDone(root, w, main))) throw httpError(409, `${w.branch} is not merged into ${main} yet: approve its review first (or remove the worktree with git yourself).`);
  const r = await git(root, ['worktree', 'remove', w.path]);
  if (r.code) throw httpError(409, `git worktree remove: ${r.err || 'failed'}`);
  // its branches go when main has them (git branch -d would compare with the branch checked out here, not main)
  for (const b of [milestone, ...(w.line?.earlier ?? [])].flatMap((m) => [`milestone/${lower(m)}`, `staging-${lower(m)}`])) {
    if ((await git(root, ['merge-base', '--is-ancestor', `refs/heads/${b}`, `refs/heads/${main}`])).code === 0) await git(root, ['branch', '-D', b]);
  }
  const s = await loadLines(root);
  s.lines = s.lines.filter((x) => x.milestone !== milestone);
  await saveLines(root, s);
  try { fs.rmdirSync(path.dirname(w.path)); } catch { /* other worktrees left */ }
  return { removed: w.path };
}
