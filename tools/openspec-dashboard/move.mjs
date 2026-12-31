// SPDX-License-Identifier: Apache-2.0
//
// Moving a project to another folder: a rename of its folder and, when it has one, of <project>.worktrees next to it.
// Git stores the paths of worktrees (repaired), and so do the dashboard's files in the git folder (rewritten).
// Everything after the checks is synchronous: no request finds the project half moved.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const fail = (message) => { throw Object.assign(new Error(message), { status: 409 }); };
const git = (dir, ...a) => { try { return execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] }).trim(); } catch { return null; } };
const under = (p, dir) => p === dir || p.startsWith(dir + path.sep);
const worktreesDir = (dir) => `${dir}.worktrees`;

// what would move where, or an error that says why not. to: the new path, or (like mv) an existing folder to move it into
export function plan(root, to) {
  if (fs.lstatSync(root).isSymbolicLink()) fail(`${root} is a symbolic link; move the folder it points to by hand.`);
  const from = fs.realpathSync(root);
  let dest = String(to ?? '').trim().replace(/^~(?=$|\/)/, os.homedir());
  if (!path.isAbsolute(dest)) fail('Give the whole path of the new folder (it starts with / or ~).');
  dest = path.resolve(dest);
  if (dest !== from && fs.existsSync(dest)) {
    if (!fs.statSync(dest).isDirectory()) fail(`${dest} is a file.`);
    dest = path.join(dest, path.basename(from));
  }
  let parent; try { parent = fs.realpathSync(path.dirname(dest)); } catch { fail(`${path.dirname(dest)} does not exist.`); }
  dest = path.join(parent, path.basename(dest));
  if (dest === from) fail('That is where it is already.');
  if (under(parent, from) || under(parent, worktreesDir(from))) fail('The new folder is inside the project.');
  if (fs.statSync(parent).dev !== fs.statSync(from).dev) fail(`${parent} is on another disk or volume: that would be a copy, not a move.`);
  const dirs = [[from, dest]];
  if (fs.existsSync(worktreesDir(from))) dirs.push([worktreesDir(from), worktreesDir(dest)]);
  for (const [, d] of dirs) if (fs.existsSync(d)) fail(`${d} exists already.`);
  const top = git(from, 'rev-parse', '--show-toplevel');
  return { from, to: dest, dirs, partOf: top && top !== from ? top : null };
}
// the new path of p, or p itself when it does not move along
export const pathAfter = (p, dirs) => { for (const [a, b] of dirs) if (under(p, a)) return b + p.slice(a.length); return p; };
const rewrite = (v, dirs) => (typeof v === 'string' ? pathAfter(v, dirs) : Array.isArray(v) ? v.map((x) => rewrite(x, dirs)) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, rewrite(x, dirs)])) : v);

// the move itself; → what did not work afterwards (the folders are moved then)
export function run({ from, to, dirs, partOf }) {
  const linked = partOf ? [] : (git(from, 'worktree', 'list', '--porcelain') ?? '').split('\n').filter((l) => l.startsWith('worktree ')).slice(1).map((l) => l.slice(9));
  const done = [];
  try { for (const d of dirs) { fs.renameSync(...d); done.push(d); } } catch (e) {
    for (const [a, b] of done.reverse()) fs.renameSync(b, a);
    fail(`Not moved: ${e.message}`);
  }
  const problems = [];
  const moved = linked.map((p) => pathAfter(p, dirs)).filter((p) => fs.existsSync(p));
  if (moved.length && git(to, 'worktree', 'repair', ...moved) === null) problems.push('git worktree repair failed: run it in the new folder');
  const common = partOf ? null : git(to, 'rev-parse', '--path-format=absolute', '--git-common-dir'), own = common && path.join(common, 'openspec-dashboard');
  for (const f of own && fs.existsSync(own) ? fs.readdirSync(own).filter((x) => x.endsWith('.json')) : []) {
    const file = path.join(own, f);
    try {
      const before = JSON.parse(fs.readFileSync(file, 'utf8')), after = rewrite(before, dirs);
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(after, null, 1)); fs.renameSync(`${file}.tmp`, file);
    } catch (e) { problems.push(`${f}: ${e.message}`); }
  }
  return problems;
}
