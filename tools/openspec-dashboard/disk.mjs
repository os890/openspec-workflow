// SPDX-License-Identifier: Apache-2.0
//
// How much disk space a project takes (its main folder and its worktrees): recorded when a milestone starts, and compared
// once the milestone is in main and the project's cleanup ran. What grew by more than the limit gets a warning.
// <git common dir>/openspec-dashboard/disk/<milestone id>: the size at its start in KB (a session may write it, too);
// warning.json: the open warning.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const MS_ID = /^M\d+[a-z]?(?:\.\d+)?$/;
const dirOf = (common) => path.join(common, 'openspec-dashboard', 'disk');
const warnFile = (common) => path.join(dirOf(common), 'warning.json');

// in KB; files that are linked several times count once. null: not known
export const measure = (main) => new Promise((resolve) => execFile('nice', ['-n', '10', 'du', '-skxc', main, ...[`${main}.worktrees`].filter((d) => fs.existsSync(d))], { timeout: 15 * 60e3, maxBuffer: 16e6 }, (e, out) => {
  resolve(e?.killed ? null : Number(String(out).trim().split('\n').at(-1)?.match(/^(\d+)\s/)?.[1]) || null); // a file that went meanwhile: exit 1, the sum is still right
}));
export function starts(common) {
  let names = []; try { names = fs.readdirSync(dirOf(common)); } catch { /* none yet */ }
  return names.filter((n) => MS_ID.test(n)).flatMap((id) => { const f = path.join(dirOf(common), id); try { const kb = Number(fs.readFileSync(f, 'utf8').trim()); return kb > 0 ? [{ id, kb, at: fs.statSync(f).mtimeMs }] : []; } catch { return []; } });
}
export function record(common, id, kb) {
  if (!MS_ID.test(id) || !kb) return;
  fs.mkdirSync(dirOf(common), { recursive: true });
  try { fs.writeFileSync(path.join(dirOf(common), id), `${kb}\n`, { flag: 'wx' }); } catch { /* recorded already */ }
}
export const forget = (common, id) => fs.rmSync(path.join(dirOf(common), id), { force: true });
export function warning(common) { try { return JSON.parse(fs.readFileSync(warnFile(common), 'utf8')); } catch { return null; } }
export function setWarning(common, w) {
  if (!w) return fs.rmSync(warnFile(common), { force: true });
  fs.mkdirSync(dirOf(common), { recursive: true }); fs.writeFileSync(warnFile(common), JSON.stringify(w));
}
// the size now against that at the start: a warning, or null when it is within the limit (GB)
export const compare = (start, kb, limitGb) => ((kb - start.kb) / 1048576 > limitGb ? { milestone: start.id, startKb: start.kb, kb, limitGb, at: Date.now() } : null);

// the milestones being worked on, from the states of the main folder and the worktrees
export const running = (states) => [...new Set(states.flatMap((s) => (s.milestones ?? []).filter((m) => !['complete', 'in review'].includes(m.status) && (m.status === 'in progress' || (s.changes ?? []).some((c) => c.milestone === m.id && c.status === 'in-progress'))).map((m) => m.id)))];
// its last approval since the start; undefined: none
export const approvalOf = (approvals, start) => approvals.filter((a) => a.at > start.at && a.milestones?.includes(start.id)).sort((a, b) => a.at - b.at).at(-1);
