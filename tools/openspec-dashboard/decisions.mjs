// SPDX-License-Identifier: Apache-2.0
//
// Decisions a session made on its own while it worked on a milestone, and answers the user gave only for now: openspec/decisions/<milestone>.md, one entry per
// decision (the format is in the ticket workflow skill's templates). The user reviews them in the dashboard: accept, or
// reject with an own suggestion, which goes into a brainstorming; the tickets saved from it are the decision's follow-up.
import fsp from 'node:fs/promises';
import path from 'node:path';

const FILE = /^[A-Za-z0-9][\w.-]{0,80}$/;
const HEAD = /^##\s+(D\d+[a-z]?)\s*[:.]?\s+(.*?)\s*$/;
const FIELD = /^[-*]\s+(Status|Ticket|Origin|Decided|Why|Alternatives|Changing it later|Suggestion|Follow-up|Reviewed):\s*(.*?)\s*$/i;
const KEY = { status: 'status', ticket: 'ticket', origin: 'origin', decided: 'decided', why: 'why', alternatives: 'alternatives', 'changing it later': 'later', suggestion: 'suggestion', 'follow-up': 'followUp', reviewed: 'reviewed' };
const httpError = (status, message) => Object.assign(new Error(message), { status });

export function parse(md) {
  const items = [];
  let it = null, key = null;
  for (const line of String(md ?? '').split(/\r?\n/)) {
    const h = line.match(HEAD);
    if (h) { it = { id: h[1], title: h[2], status: 'open' }; items.push(it); key = null; continue; }
    if (/^#{1,2}\s/.test(line)) { it = null; continue; }
    if (!it) continue;
    const f = line.match(FIELD);
    if (f) { key = KEY[f[1].toLowerCase()]; it[key] = f[2]; continue; }
    if (key && /^\s{2,}\S/.test(line)) it[key] = `${it[key]} ${line.trim()}`.trim(); // a wrapped value
    else if (line.trim()) key = null;
  }
  for (const x of items) {
    x.status = /^(accepted|rejected)\b/i.exec(x.status)?.[1].toLowerCase() ?? 'open';
    x.ticket = (x.ticket ?? '').replace(/`/g, '');
    x.followUps = (x.followUp ?? '').split(/[,\s]+/).map((t) => t.replace(/`/g, '')).filter((t) => /^[a-z0-9][a-z0-9-]*$/.test(t));
    delete x.followUp;
  }
  return items;
}
// still to do for the user: not decided yet, or rejected without a ticket for the own idea
export const isPending = (x) => !x.elsewhere && (x.status === 'open' || (x.status === 'rejected' && !x.followUps.length));
// Every checkout of a repository (the main folder, its worktrees) has a copy of the files, and a review stays in the one
// it was made in until that is merged. files: what readAll says here; others: [{ files, ...where }], the other checkouts.
// An entry still to do here that is reviewed there gets elsewhere ({ ...where, status }) and is not asked again. Only the
// same decision: a number alone can be another one's, when two lines each added one
export function markElsewhere(files, others) {
  return files.map((f) => {
    const items = f.items.map((x) => {
      if (!isPending(x)) return x;
      for (const { files: theirs, ...where } of others) {
        const y = theirs.find((o) => o.file === f.file)?.items.find((i) => i.id === x.id && i.title === x.title && i.decided === x.decided);
        if (y && y.status !== 'open' && (x.status === 'open' || !isPending(y))) return { ...x, elsewhere: { ...where, status: y.status } };
      }
      return x;
    });
    return { ...f, items, pending: items.filter(isPending).length };
  });
}

// the other way round, on a worktree's page: how many of its answers the main folder (theirs) does not have yet
export const markUnmerged = (files, theirs) => files.map((f) => {
  const main = theirs.find((o) => o.file === f.file)?.items ?? [];
  const n = f.items.filter((x) => x.status !== 'open' && !isPending(x) && main.some((y) => y.id === x.id && y.title === x.title && y.decided === x.decided && y.status === 'open')).length;
  return n ? { ...f, unmerged: n } : f;
});

// sets fields of one entry (null removes one); everything else in the file stays as it is
export function update(md, id, fields) {
  const lines = String(md ?? '').split('\n');
  const at = lines.findIndex((l) => l.match(HEAD)?.[1] === id);
  if (at < 0) return null;
  let end = lines.findIndex((l, i) => i > at && /^#{1,2}\s/.test(l));
  if (end < 0) end = lines.length;
  const block = lines.slice(at, end);
  for (const [name, value] of Object.entries(fields)) {
    const i = block.findIndex((l) => l.match(FIELD)?.[1].toLowerCase() === name.toLowerCase());
    let n = 1;
    if (i >= 0) while (i + n < block.length && /^\s{2,}\S/.test(block[i + n])) n++;
    const line = value == null ? [] : [`- ${name}: ${String(value).replace(/\s*\n\s*/g, ' ').trim()}`];
    if (i >= 0) block.splice(i, n, ...line);
    else if (line.length) {
      let last = block.length;
      while (last > 1 && !block[last - 1].trim()) last--;
      block.splice(last, 0, ...(last === 1 ? ['', ...line] : line));
    }
  }
  return [...lines.slice(0, at), ...block, ...lines.slice(end)].join('\n');
}

export async function readAll(openspec) {
  const dir = path.join(openspec, 'decisions'), out = [];
  for (const e of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const name = e.name.replace(/\.md$/, '');
    if (!e.isFile() || name === e.name || !FILE.test(name)) continue;
    const items = parse(await fsp.readFile(path.join(dir, e.name), 'utf8').catch(() => ''));
    if (items.length) out.push({ file: name, items, pending: items.filter(isPending).length });
  }
  return out.sort((a, b) => a.file.localeCompare(b.file, 'en', { numeric: true }));
}

const fileOf = (root, file) => {
  if (!FILE.test(String(file ?? ''))) throw httpError(400, 'Which decisions?');
  return path.join(root, 'openspec', 'decisions', `${file}.md`);
};
export async function get(root, { file, id }) {
  const x = parse(await fsp.readFile(fileOf(root, file), 'utf8').catch(() => '')).find((y) => y.id === id);
  if (!x) throw httpError(404, `No decision ${id} in openspec/decisions/${file}.md.`);
  return x;
}
// op: accept | reject (text: the user's own suggestion) | follow-up (ticket: saved from the brainstorming)
export async function act(root, { file, id, op, text, ticket }, write) {
  const f = fileOf(root, file), x = await get(root, { file, id }), today = new Date().toISOString().slice(0, 10);
  let fields;
  if (op === 'accept') fields = { Status: 'accepted', Suggestion: null, Reviewed: today };
  else if (op === 'reject') {
    if (!String(text ?? '').trim()) throw httpError(400, 'Say what you would do instead: the brainstorming starts from it.');
    fields = { Status: 'rejected', Suggestion: String(text).slice(0, 4000), Reviewed: today };
  } else if (op === 'follow-up') {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(String(ticket ?? ''))) throw httpError(400, 'Which ticket?');
    if (x.status !== 'rejected') throw httpError(409, `${id} is ${x.status}, not rejected.`);
    fields = { 'Follow-up': [...new Set([...x.followUps, ticket])].map((t) => `\`${t}\``).join(', ') };
  } else throw httpError(400, 'Accept or reject it.');
  if (op !== 'follow-up' && x.followUps.length) throw httpError(409, `${id} has follow-up tickets already: ${x.followUps.join(', ')}.`);
  await write(f, update(await fsp.readFile(f, 'utf8'), id, fields));
  return get(root, { file, id });
}

// The user reviews the decisions of a milestone once it is handed over, not while its session still works on it: it is
// complete, or in review and (with a review branch) merged there, which is the last step of the session. While its rework
// is being done it is not ready. A roadmap without statuses: all its tickets are archived. A file named after a change (no milestones): once the change is archived.
export function isReady(file, { milestones = [], changes = [], review = null }) {
  const m = milestones.find((x) => x.id === file);
  if (!m) return changes.find((c) => c.name === file)?.status === 'archived';
  const handed = (x) => {
    if (x.status === 'complete') return true;
    if (!x.status) { const own = changes.filter((c) => c.milestone === x.id); return own.length > 0 && own.every((c) => c.status === 'archived'); }
    if (x.status !== 'in review') return false;
    const bs = review?.branches ?? [];
    return !bs.length || bs.some((b) => b.milestones?.includes(x.id) || b.approved?.some((a) => a.milestones?.includes(x.id)));
  };
  return handed(m) && milestones.filter((x) => x.id.startsWith(`${file}.`)).every(handed);
}
