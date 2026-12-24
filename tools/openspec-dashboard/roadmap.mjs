// Parsing of openspec/roadmap.md and tasks.md: the rows, the milestones and what the board cannot read (warnings).
// No I/O here, so it can be tested on its own (test/roadmap.test.mjs).

// Roadmap rows are numbered 1, 2, 3 …, optionally with letters for a ticket added later between two others (2a,
// 10b; after 2z comes 2za). References are those labels, single or as ranges: "5–8" (5, 6, 7, 8), "10a–10c" (10a, 10b,
// 10c) or "1za–1zj" (the last letter counts up).
export const orderNum = (label) => parseInt(label, 10);
// the labels of a range of lettered rows of one number whose letters differ only in the last one ("1za–1zj"), else null
const letterRange = (n1, s1, n2, s2) => {
  if (n1 !== n2 || !s1 || s1.length !== s2.length || s1.slice(0, -1) !== s2.slice(0, -1)) return null;
  const out = [];
  for (let c = s1.charCodeAt(s1.length - 1); c <= s2.charCodeAt(s2.length - 1); c++) out.push(n1 + s1.slice(0, -1) + String.fromCharCode(c));
  return out;
};
export function parseNumberList(s) {
  const out = [];
  for (const tok of s.split(',').map((t) => t.trim()).filter(Boolean)) {
    const r = tok.match(/^(\d+)([a-z]*)\s*[–—-]\s*(\d+)([a-z]*)$/);
    if (r && !r[2] && !r[4]) { for (let i = Number(r[1]); i <= Number(r[3]); i++) out.push(String(i)); }
    else if (r) out.push(...(letterRange(r[1], r[2], r[3], r[4]) ?? [r[1] + r[2], r[3] + r[4]]));
    else if (/^\d+[a-z]*$/.test(tok)) out.push(tok);
  }
  return out;
}
// the label after a lettered or plain one that no row has yet: 3 → 3a, 3a → 3b, 3z → 3za
export function nextLabel(label, taken) {
  const next = (l) => (/\d$/.test(l) || l.endsWith('z') ? l + 'a' : l.slice(0, -1) + String.fromCharCode(l.charCodeAt(l.length - 1) + 1));
  let l = next(String(label));
  while (taken.has(l)) l = next(l);
  return l;
}
// "| 2a ✓ | `name` | … |": the order label, an optional mark after it (e.g. ✓ for done), the other cells
export const ROADMAP_ROW = /^\|\s*(\d+[a-z]*)(?![\w])([^|]*)\|(.*)\|\s*$/;

export function parseDeps(raw) {
  const soft = [];
  const hardText = raw.replace(/\(([^)]*)\)/g, (_, inner) => { soft.push(...parseNumberList(inner)); return ''; });
  return { dependsOn: parseNumberList(hardText), softDependsOn: soft };
}

// the rows of a milestone: the range (or single row) at the start of its parentheses, "(22–40; …)" or "(41)"; a number
// later in the text ("not planned in rows yet; after M3") is not one. A row with a letter ("(57a; rework)") is no range.
export function parseRange(text) {
  // rows with letters may come first: "1h, 2–4, 4a"
  const s = String(text).replace(/^\s*(?:\d+[a-z]+(?:\s*[–—-]\s*\d+[a-z]+)?\s*,\s*)+/, '');
  const m = String(s).match(/^\s*(\d+)\s*[–—-]\s*(\d+)(?![\w])/);
  if (m) return [Number(m[1]), Number(m[2])];
  const n = String(s).match(/^\s*(\d+)(?![\w])/);
  return n ? [Number(n[1]), Number(n[1])] : [null, null];
}

// a milestone id: M1, M1b, and a rework milestone of one: M3c.1, M3c.2
export const MILESTONE_ID = /M\d+[a-z]?(?:\.\d+)?/;
const MS_HEAD = new RegExp(`^- \\*\\*(${MILESTONE_ID.source})\\s+"([^"]+)"\\*\\*\\s*\\(`);
const MS_LOOSE = /^- \*\*M\d/;
// the status of a milestone: one part of its parentheses (split at ; and ,) that is exactly one of these words
export const MS_STATUS = ['planned', 'in progress', 'in review', 'rework', 'complete'];

export function parseRoadmap(md) {
  const rows = [];
  const milestones = [];
  const warnings = [];
  const lines = (md ?? '').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const row = line.match(ROADMAP_ROW);
    if (row) {
      const [change = '', context = '', depends = '', goal = ''] = row[3].split('|').map((c) => c.trim());
      rows.push({ order: row[1], seq: rows.length, name: change.replace(/`/g, ''), context, dependsRaw: depends, goal, ...parseDeps(depends) });
      continue;
    }
    if (!MS_LOOSE.test(line)) continue;
    const at = i + 1;
    // the whole list item: the header line and its indented continuation lines (the parentheses may wrap)
    let text = line;
    while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) text += ' ' + lines[++i].trim();
    const head = text.match(MS_HEAD);
    if (!head) { warnings.push({ kind: 'milestone', line: at, text: line.slice(0, 160), why: 'expected - **M<n> "<title>"** (<rows>; <status>): <summary>' }); continue; }
    let depth = 0, end = -1;
    for (let k = head[0].length - 1; k < text.length; k++) {
      if (text[k] === '(') depth++;
      else if (text[k] === ')' && --depth === 0) { end = k; break; }
    }
    // a short mark may follow the parentheses, before the ":" ("(3–9) ✓ closed 2026-01-22:")
    const mark = end < 0 ? null : text.slice(end + 1).match(/^([^:()]{0,60}):/);
    if (!mark) { warnings.push({ kind: 'milestone', line: at, text: line.slice(0, 160), why: 'the parentheses with the rows do not close, or no ":" follows them' }); continue; }
    const inner = text.slice(head[0].length, end);
    const [from, to] = parseRange(inner);
    // the rows with letters named before the first ";", also as ranges, belong to this milestone by name ("44–53 with
    // 48a and 49", "57a", "1x–1z, 1za–1zj"), whatever the numeric ranges say
    const labels = [...(inner.split(';')[0].matchAll(/(?<![\w.–—-])(\d+[a-z]+(?:\s*[–—-]\s*\d+[a-z]+)?)(?![\w])/g))].flatMap((x) => parseNumberList(x[1]));
    const parts = inner.split(/[;,]/).map((x) => x.trim().toLowerCase());
    const status = MS_STATUS.find((s) => parts.includes(s)) ?? (/✓|\b(closed|complete|done)\b/i.test(mark[1]) ? 'complete' : null);
    const id = head[1];
    if (milestones.some((m) => m.id === id)) warnings.push({ kind: 'milestone', line: at, text: line.slice(0, 160), why: `${id} is there twice` });
    milestones.push({ id, title: head[2], from, to, labels, status, summary: text.slice(end + 1 + mark[0].length).trim() });
  }
  for (const r of rows) if (rows.filter((x) => x.order === r.order).length > 1 && rows.find((x) => x.order === r.order) === r) warnings.push({ kind: 'row', text: `| ${r.order} | ${r.name}`, why: `row number ${r.order} is there more than once` });
  return { rows, milestones, warnings };
}

// The follow-up milestone of a milestone: the user's review of the decisions sessions made in it (decisions.mjs), and the
// tickets that come out of it. It is a planned one with the next free letter (M5 -> M5b), found by its title.
const followUpTitle = (base) => `Follow-up of ${base}`;
export const followUpOf = (milestones, base) => milestones.find((m) => m.title === followUpTitle(base)) ?? null;
const setStatus = (md, m, status) => md.split('\n').map((l) => (l.startsWith(`- **${m.id} "${m.title}"**`) ? l.replace(/;\s*[a-z ]+(?=\))/, `; ${status}`) : l)).join('\n');
// there is one that is not complete: { md, id }, or null when the roadmap does not know the milestone
export function ensureFollowUp(md, base) {
  const { milestones } = parseRoadmap(md), have = followUpOf(milestones, base);
  if (have) return { md: have.status === 'complete' ? setStatus(md, have, 'planned') : md, id: have.id };
  const m = milestones.find((x) => x.id === base);
  if (!m) return null;
  const [, num, letter] = base.match(/^(M\d+)([a-z]?)/), taken = new Set(milestones.map((x) => x.id));
  let c = (letter || 'a').charCodeAt(0) + 1;
  while (c <= 122 && taken.has(num + String.fromCharCode(c))) c++;
  if (c > 122) return null;
  const id = num + String.fromCharCode(c), lines = md.split('\n');
  let at = lines.findIndex((l) => l.startsWith(`- **${base} "${m.title}"**`)) + 1;
  while (at < lines.length && /^\s{2,}\S/.test(lines[at])) at++;
  lines.splice(at, 0, `- **${id} "${followUpTitle(base)}"** (no rows; planned): the review of the decisions in`, `  openspec/decisions/${base}.md, and the tickets that come out of it.`);
  return { md: lines.join('\n'), id };
}
// everything is reviewed and no ticket came out of it: nothing is left to do in it
export function completeFollowUp(md, base) {
  const { rows, milestones } = parseRoadmap(md), m = followUpOf(milestones, base);
  return !m || m.status === 'complete' || rows.some((r) => milestoneOf(milestones, r.order)?.id === m.id) ? md : setStatus(md, m, 'complete');
}

// the milestone a roadmap row belongs to: one that names the row with its letter, else the one whose range holds its
// number (a rework milestone names its rows with a letter, "(57a; rework)", so it has no range)
export function milestoneOf(milestones, label) {
  if (label == null) return null;
  const named = milestones.find((m) => m.labels?.includes(String(label)));
  if (named) return named;
  const n = orderNum(label);
  return milestones.find((m) => m.from != null && n >= m.from && n <= m.to) ?? null;
}

// tasks.md: groups of "- [ ] 1.2 text; verify: …"; a number that is there twice is a warning (the board keeps both)
export function parseTasks(md) {
  const groups = [];
  const seen = new Map(), warnings = [];
  let g = null;
  for (const line of md.split('\n')) {
    const h = line.match(/^#{2,3}\s+(.*)$/);
    if (h) { g = { title: h[1].trim(), items: [] }; groups.push(g); continue; }
    const t = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/);
    if (!t) continue;
    if (!g) { g = { title: 'Tasks', items: [] }; groups.push(g); }
    let text = t[2].trim();
    let id = null;
    const idm = text.match(/^(\d+(?:\.\d+)*)\.?\s+(.*)$/);
    if (idm) { id = idm[1]; text = idm[2]; }
    let verify = null;
    const vi = text.search(/;\s*verify:\s*/i);
    if (vi >= 0) { verify = text.slice(vi).replace(/^;\s*verify:\s*/i, ''); text = text.slice(0, vi); }
    if (id) { if (seen.get(id) === 1) warnings.push({ kind: 'task', task: id, why: `task ${id} is there more than once` }); seen.set(id, (seen.get(id) ?? 0) + 1); }
    g.items.push({ id: id ?? `${groups.length}.${g.items.length + 1}`, text, verify, done: t[1] !== ' ' });
  }
  const kept = groups.filter((x) => x.items.length);
  for (const x of kept) { x.total = x.items.length; x.done = x.items.filter((i) => i.done).length; }
  return {
    groups: kept,
    total: kept.reduce((a, x) => a + x.total, 0),
    done: kept.reduce((a, x) => a + x.done, 0),
    ...(warnings.length ? { warnings } : {}),
  };
}
