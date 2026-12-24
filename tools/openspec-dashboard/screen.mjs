// SPDX-License-Identifier: Apache-2.0
//
// What the terminal of a Claude Code session shows, read from its visible text: its input box, whether it asks
// something, and whether a text that was typed there was really sent (server.mjs types it, through macOS Terminal).
export const squash = (t) => t.replace(/\s+/g, ' ').trim();
const linesOf = (contents) => contents.replace(/\s+$/, '').split('\n');
// the lines between the last two horizontal rules, and what is above and from there on; null without two rules (the
// session still starts, or the screen was read while it was drawn)
function parts(contents) {
  const ls = linesOf(contents), rules = ls.map((l, i) => (/^─{10,}/.test(l.trim()) ? i : -1)).filter((i) => i >= 0);
  if (rules.length < 2) return null;
  const [a, b] = rules.slice(-2);
  return { above: ls.slice(0, a).join('\n'), box: squash(ls.slice(a + 1, b).join(' ')), from: ls.slice(a).join('\n') };
}
// the text in the input box of Claude Code ('' when it is empty, or there is none)
export const inputBox = (contents) => (parts(contents)?.box ?? '').replace(/^❯\s*/, '');
export const hasInputBox = (contents) => /^❯/.test(parts(contents)?.box ?? '');
const ASKING = /Do you want to|\b1\. Yes\b|❯ 1\.|Enter to confirm|Enter to select|Esc to cancel/i;
// a question or menu of Claude Code (permission, trust, choice). It takes the place of the input box: while the box is
// there, only what is in and below it counts, not an answer above it that says "Do you want to …"
export function asks(contents) {
  const p = parts(contents);
  return ASKING.test(p && /^❯/.test(p.box) && !ASKING.test(p.from) ? p.from : linesOf(contents).slice(-30).join('\n'));
}
const count = (t, x) => t.split(x).length - 1;

// The text was typed, with a Return after it: is it sent? Claude Code takes a text that comes at once as a paste, where
// the Return does not send it (2.1.357 and later: never, "review your prompt · enter to send"; before: long texts), so
// Return is pressed again while the text sits in the box. "Sent" needs a sign: it was in the box and left it, it is
// above the box once more than before, or submitted() says so. A session that just started and shows no sign lost the
// text (it was not ready for it): typed once more, and an error when that does not help either.
// check() → the screen, enter() presses Return, type() types the text again; before: the screen before typing.
// → 'sent', 'asking' (it asks something now), 'unseen' (a running session: sent and scrolled away, or cleared by it),
//   'in box' (Return did not go through), 'lost'
export async function confirmTyped({ text, before = '', fresh = false, check, enter, type, submitted = () => false, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const head = squash(text).slice(0, 40);
  const shown = (c) => count(squash(parts(c)?.above ?? c), head);
  const had = shown(before);
  let inBox = false, was = false, again = false, blank = 0;
  for (let i = 0; i < (fresh ? 24 : 12); i++) {
    await sleep(i < 4 ? 300 : 500);
    const now = await check(), p = parts(now), box = inputBox(now);
    // a long text shows as "[Pasted text #1]" (in parts: "[Pasted text #1][Pasted text #2]" and a typed tail), not as itself
    const starts = box.startsWith(head) || /^\[Pasted text #\d+/.test(box);
    // (a question with the text in it is no input box: Return would answer it)
    inBox = starts || ((box.includes(head) || /\[Pasted text #\d+/.test(box)) && !asks(now));
    if (inBox) { was = true; blank = 0; await enter(); continue; }
    if (asks(now)) return 'asking';
    if (submitted()) return 'sent';
    if (!p) continue; // half drawn: no proof of anything
    if (was || shown(now) > had) return 'sent';
    blank++;
    if (!fresh && i >= 5) return 'unseen';
    if (fresh && !again && blank >= 8) { again = true; blank = 0; await type(); }
  }
  return inBox ? 'in box' : fresh ? 'lost' : 'unseen';
}

// ---- what it asks, as a card for the page (answered there by server.mjs)
// a permission prompt of Claude Code (a command, an edit, a fetch, a read outside the working directories, also one a
// sub-agent asks for): a question ("Do you want to …?", "Allow this read …?") right above numbered options, below
// what it wants to do (between the last horizontal rule and the question)
// 2.1.356 in an unattended session: "⚠ Claude Code will automatically block this request in 0:25, to avoid holding up an
// unattended session", a countdown that changes every second. The card shows the time it ends instead (a card is drawn
// again only when its id changes), and the id leaves that time out, so the card and its answer stay the same question.
const COUNTDOWN = /(\bautomatically \w+ this request) in (\d+):(\d\d)\b/i;
const countdownAt = (detail) => detail.replace(COUNTDOWN, (_, a, m, sec) => `${a} at ${new Date(Date.now() + (Number(m) * 60 + Number(sec)) * 1000).toLocaleTimeString('en-GB')}`);
function screenPermission(ls) {
  const qi = ls.findLastIndex((l, i) => /\S.*\?\s*$/.test(l) && /^\s*(?:❯\s*)?1\.\s/.test(ls.slice(i + 1).find((x) => x.trim()) ?? ''));
  if (qi < 0) return screenMenu(ls);
  if (qi < 0 || ls.slice(qi).some((l) => /Enter to select/i.test(l))) return null;
  const optRe = /^\s*(?:❯\s*)?(\d+)\.\s+(.*?)\s*$/, options = [];
  for (let i = qi + 1; i < ls.length; i++) {
    const m = ls[i].match(optRe);
    if (m && Number(m[1]) === options.length + 1) { options.push({ n: Number(m[1]), label: m[2], description: '' }); continue; }
    if (options.length && /^\s{4,}\S/.test(ls[i]) && !optRe.test(ls[i])) { options.at(-1).label += ' ' + ls[i].trim(); continue; } // a wrapped label
    if (options.length) break;
  }
  if (options.length < 2) return null;
  const top = ls.slice(0, qi).findLastIndex((l) => /^\s*─{10,}\s*$/.test(l));
  const body = ls.slice(top + 1, qi).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() && !/^\s*[╌─]{10,}$/.test(l));
  const title = (body.shift() ?? '').trim();
  const detail = countdownAt(body.map((l) => l.replace(/^\s?│ ?/, '').replace(/^ /, '')).join('\n')).slice(0, 2000);
  const nos = options.filter((o) => /^No\b/i.test(o.label)); // to decline with own words: a "No" that changes no setting ("No, and ask again next time", not "…block … from now on")
  const no = nos.find((o) => !/from now on|block|don't ask|never|always/i.test(o.label)) ?? nos[0];
  return { kind: 'permission', question: ls[qi].trim(), title, detail, multi: false, tabs: [], options: options.map(({ label }) => ({ label, description: '' })), chat: no ? no.n : null };
}
// a confirmation without numbers (e.g. "Permanently delete "…"?" with "❯ No" and "Yes"): the question, then only short
// option lines (❯ marks the selected one), then the footer "Esc to cancel"; answered with arrow keys and Return
function screenMenu(ls) {
  const foot = ls.findLastIndex((l) => /Esc to cancel|Enter to confirm/i.test(l));
  if (foot < 0 || ls.slice(foot + 1).some((l) => l.trim())) return null;
  const qi = ls.slice(0, foot).findLastIndex((l) => /\S.*\?\s*$/.test(l));
  if (qi < 0) return null;
  const lines = ls.slice(qi + 1, foot).filter((l) => l.trim());
  if (lines.length < 2 || lines.length > 6 || lines.some((l) => !/^\s+\S/.test(l) || l.trim().length > 80 || /^\s*(?:❯\s*)?\d+\.\s/.test(l))) return null;
  const cursor = lines.findIndex((l) => /^\s*❯/.test(l));
  if (cursor < 0) return null;
  const options = lines.map((l) => ({ label: l.replace(/^\s*❯?\s*/, '').trim(), description: '' }));
  const top = ls.slice(0, qi).findLastIndex((l) => /^\s*─{10,}\s*$/.test(l));
  const body = ls.slice(top + 1, qi).map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim() && !/^\s*[╌─]{10,}$/.test(l));
  const no = options.findIndex((o) => /^No\b/i.test(o.label));
  return { kind: 'permission', menu: 'arrows', cursor, question: ls[qi].trim(), title: (body.shift() ?? '').trim(), detail: countdownAt(body.map((l) => l.trim()).join('\n')).slice(0, 2000), multi: false, tabs: [], options, chat: no >= 0 ? no + 1 : null };
}
// the tab line of a card of several questions: older versions "←  ☐ Scope  ✔ Errors  ✔ Submit  →" (marks before the
// labels), newer ones "Ask  Scope ✔   Errors   Submit" (a ✔ after the answered ones); one question: "Ask · Scope"
const TAB_LINE = /^\s*(?:←.*→|Ask\s{2,}\S.*\s{2,}Submit|Ask\s+·\s+\S.*)\s*$/;
function tabsOf(line) {
  if (!line || /^\s*Ask\s+·/.test(line)) return [];
  const parts = line.trim().replace(/^←\s*/, '').replace(/\s*→$/, '').split(/\s{2,}/).filter(Boolean);
  const old = parts.some((t) => /^[☐☒✔✓]\s/.test(t));
  return parts.filter((t, i) => !(i === 0 && !old && t === 'Ask'))
    .map((t) => (old ? { done: !/^☐/.test(t), label: t.replace(/^[☐☒✔✓]\s+/, '') } : { done: /\s[✔✓]$/.test(t), label: t.replace(/\s+[✔✓]$/, '') }))
    .map((t) => ({ ...t, label: t.label.trim() })).filter((t) => t.label && !/^Submit$/i.test(t.label));
}
export const TYPE_RE = /^Type something(?: else)?\.?$/i; // the own answer's field while empty: "Type something." (older), "Type something else"
export function screenAsk(screen) {
  const ls = String(screen ?? '').replace(/\s+$/, '').split('\n').slice(-60);
  // the footer: "… Enter to select · Esc to cancel"; several choices (newer versions): "… Space to toggle · Esc to cancel";
  // 2.1.346 writes it in lower case ("↑/↓ to navigate · enter to select · esc to cancel"); while the own answer's field
  // holds a text and is selected: "… enter to submit · ctrl+g to edit in Vim · esc to cancel"
  const FOOT = /Enter to select|Space to toggle|Enter to submit/i;
  const foot = ls.findLastIndex((l) => FOOT.test(l));
  const editing = /Enter to submit/i.test(ls[foot] ?? '');
  if (foot < 0) return screenPermission(ls);
  const optRe = /^\s*(?:❯\s*)?(\d+)\.\s+(.*?)\s*$/;
  // the last step of a card of several questions: the answers ("Color → Red", older versions under "Review your
  // answers"), then "❯ 1. Submit answers" and "2. Cancel"
  const subAt = ls.findLastIndex((l, i) => i < foot && foot - i < 12 && /^\s*(?:❯\s*)?\d+\.\s+Submit answers\s*$/.test(l));
  if (subAt >= 0) {
    const top = ls.slice(0, subAt).findLastIndex((l, i) => i > subAt - 40 && (/Review your answers/.test(l) || TAB_LINE.test(l) || /^\s*─{10,}\s*$/.test(l)));
    const options = [], body = []; let cursor = null;
    for (const l of ls.slice(top + 1, foot)) {
      const m = l.match(optRe);
      if (m) { if (/^\s*❯/.test(l)) cursor = options.length; options.push({ label: m[2], description: '' }); } // from 0, as pickOption counts
      else if (!options.length && l.trim() && !/^─{5,}/.test(l.trim()) && !/Review your answers/.test(l)) body.push(l.trim());
    }
    return { kind: 'review', menu: 'arrows', cursor, question: 'Review your answers', title: '', detail: body.join('\n').slice(0, 3000), multi: false, tabs: [], tabCount: 0, options, chat: null };
  }
  // the card's option 1: the first one below its tabs ("Ask · …"), or, without that line (older versions), the last one
  // above the footer. Not just the first number on the screen: the conversation above a card may have numbered lists
  const tabAt = ls.findLastIndex((l, i) => i < foot && i > foot - 50 && TAB_LINE.test(l)), isFirst = (l, i) => i > tabAt && i < foot && l.match(optRe)?.[1] === '1';
  const first = tabAt >= 0 ? ls.findIndex(isFirst) : ls.findLastIndex(isFirst);
  if (first < 0) return null;
  const options = []; let chat = null, multi = false, cursor = null, typeN = null, nextN = null, n = 0, field = null;
  for (let i = first; i < foot; i++) {
    const m = ls[i].match(optRe);
    if (m) {
      n = Number(m[1]);
      if (/^\s*❯/.test(ls[i])) cursor = n; // the selected line (arrow keys move from there)
      let label = m[2]; const box = label.match(/^\[(.)\]\s*/);
      if (box) { multi = true; label = label.slice(box[0].length); }
      if (/^Chat about this$/i.test(label)) chat = n;
      else if (TYPE_RE.test(label)) typeN = n; // the own answer: selected, then typed
      else if (editing && /^\s*❯/.test(ls[i])) { typeN = n; field = label; } // the own answer's field with its text
      else options.push({ n, label, description: '', ...(box ? { on: box[1].trim() !== '' } : {}) });
      continue;
    }
    const t = ls[i].trim();
    // several choices (newer versions): "Next" (or "Submit") below the options, the line after the last number
    if (/^(?:❯\s*)?(?:Next|Submit)$/.test(t) && n) { nextN = n + 1; if (/^❯/.test(t)) cursor = nextN; continue; }
    if (!t || /^─{5,}/.test(t)) continue;
    if (field != null && typeN === n && /^\s{4,}/.test(ls[i])) { field += ' ' + t; continue; } // its text, wrapped
    const o = options.at(-1);
    if (o && /^\s{4,}/.test(ls[i]) && o.n === n) o.description = (o.description ? o.description + ' ' : '') + t;
  }
  // a text that came as a paste (2.1.346: a long one, typed with its Return in one go) keeps the Return as a new line at
  // its end: an empty line more above the footer
  let blank = 0; while (field != null && foot - 1 - blank >= 0 && !ls[foot - 1 - blank].trim()) blank++;
  const fieldNl = field != null && blank >= 2;
  // a question card has its own-answer field ("Type something…") or, in older versions, "Chat about this"; other
  // menus with "Enter to select" (pickers, settings) have neither
  if ((!chat && !typeN) || !options.length) return null;
  let q = first - 1; while (q >= 0 && !ls[q].trim()) q--;
  // the question's lines; some versions draw a bar on their left ("│ Every import …"); above them the tabs or "Ask · …"
  const qLines = []; while (q >= 0 && ls[q].trim() && !TAB_LINE.test(ls[q]) && !/^─{5,}/.test(ls[q].trim())) qLines.unshift(ls[q].trim().replace(/^[│┃|]\s?/, '')), q--;
  // the tabs of a card of several questions; answered ones are checked. tabs: the open ones, the shown question first
  // (taken to be the first open one), tabCount: all questions of the card
  const tabsAll = tabsOf(ls[tabAt]);
  const open = tabsAll.filter((t) => !t.done).map((t) => t.label);
  const tabs = open.length ? open : tabsAll.map((t) => t.label), tabCount = tabsAll.length;
  const question = qLines.join(' ').trim();
  if (!question) return null;
  return { question, multi, tabs, tabCount, ...(tabCount > 1 || !chat ? { menu: 'arrows' } : {}), cursor, typeN, nextN, ...(field != null ? { field, fieldNl } : {}), options: options.map(({ label, description, on }) => ({ label, description: description === label || description === label.replace(/\s*\(recommended\)/i, '') ? '' : description, ...(on != null ? { on } : {}) })), chat };
}
