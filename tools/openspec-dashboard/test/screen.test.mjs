// node --test test/  (typing into a session's terminal: screens as Claude Code 2.1.357 draws them, without a terminal)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asks, confirmTyped, hasInputBox, inputBox, screenAsk } from '../screen.mjs';

const RULE = '─'.repeat(120), TEXT = '/goal start/continue with milestone M4 "Portability (Windows/Linux)" until it is finished and merged';
const screen = (box, above = '', below = '') => `▗ ▗   ▖ ▖  Claude Code v2.1.357\n${above}\n${RULE}\n❯ ${box}\n${RULE}\n  ⏵⏵ auto mode on (shift+tab to cycle)${below}\n\n\n`;
const IDLE = screen('Try "fix typecheck errors"');
const TRUST = `${RULE}\n Trust this folder?\n /x/proj\n ❯ No, exit\n   Yes, I trust this folder\n enter to confirm · esc to cancel\n`;
const PERMISSION = `⏺ Bash(ls)\n${RULE}\n Bash command\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n Esc to cancel\n`;
// a terminal: what it shows after each look; Return and typing change it
function term({ first = [], onEnter = null, onType = null, ...o }) {
  const t = { enters: 0, types: 0, queue: [...first], now: IDLE };
  const go = (f) => { const r = f?.(t); if (r) t.queue = [].concat(r); };
  return Object.assign(t, { run: () => confirmTyped({ text: TEXT, before: IDLE, sleep: async () => {},
    check: async () => { if (t.queue.length) t.now = t.queue.shift(); return t.now; },
    enter: async () => { t.enters++; go(onEnter); }, type: async () => { t.types++; go(onType); }, ...o }) });
}
const inBox = screen(TEXT), sent = screen('', `❯ ${TEXT}\n⏺ OK`);

test('the text stays in the box after its Return (2.1.357): Return is pressed, and it is sent', async () => {
  const t = term({ first: [IDLE, inBox], onEnter: () => sent });
  assert.equal(await t.run(), 'sent');
  assert.equal(t.enters, 1);
});

test('the first Return is ignored: pressed again', async () => {
  const t = term({ first: [inBox], onEnter: (x) => (x.enters === 2 ? sent : inBox) });
  assert.equal(await t.run(), 'sent');
  assert.equal(t.enters, 2);
});

test('the same message further up on the screen does not count as sent', async () => {
  const before = screen('', `❯ ${TEXT}\n⏺ done`), box = screen(TEXT, `❯ ${TEXT}\n⏺ done`);
  const t = term({ before, first: [before, before, box], onEnter: () => screen('', `❯ ${TEXT}\n⏺ done\n❯ ${TEXT}`) });
  assert.equal(await t.run(), 'sent');
  assert.equal(t.enters, 1);
});

test('a screen read while it is drawn does not count as sent', async () => {
  const half = `▗ ▗   Claude Code\n${RULE}\n❯ ${TEXT}\n`;
  const t = term({ first: [half, inBox], onEnter: () => sent });
  assert.equal(await t.run(), 'sent');
  assert.equal(t.enters, 1);
});

test('a new session that shows the text late still gets its Return', async () => {
  const t = term({ fresh: true, first: [...Array(7).fill(IDLE), inBox], onEnter: () => sent });
  assert.equal(await t.run(), 'sent');
  assert.deepEqual([t.enters, t.types], [1, 0]);
});

test('a new session that lost the text gets it once more, and an error when that does not help', async () => {
  const t = term({ fresh: true, onType: () => inBox, onEnter: () => sent });
  assert.equal(await t.run(), 'sent');
  assert.deepEqual([t.enters, t.types], [1, 1]);
  const u = term({ fresh: true });
  assert.equal(await u.run(), 'lost');
  assert.equal(u.types, 1);
});

test('sent already, says Claude Code: not typed again', async () => {
  const t = term({ fresh: true, submitted: () => true });
  assert.equal(await t.run(), 'sent');
  assert.deepEqual([t.enters, t.types], [0, 0]);
});

test('a message with the words of a question in it is sent like any other', async () => {
  const text = 'Do you want to know more? 1. Yes: read the spec', box = screen(text);
  const t = term({ text, first: [box], onEnter: () => screen('', `❯ ${text}`) });
  assert.equal(await t.run(), 'sent');
  assert.equal(t.enters, 1);
});

test('Return never answers a question', async () => {
  for (const q of [TRUST, PERMISSION, `❯ ${TEXT}\n${PERMISSION}`]) {
    const t = term({ first: [q], fresh: true });
    assert.equal(await t.run(), 'asking');
    assert.deepEqual([t.enters, t.types], [0, 0]);
  }
});

test('a long text shown as a paste; a text that never leaves the box; a running session that cleared its screen', async () => {
  const t = term({ first: [screen('[Pasted text #1 +3 lines]')], onEnter: () => screen('', 'x') });
  assert.equal(await t.run(), 'sent');
  assert.equal(await term({ first: [inBox] }).run(), 'in box');
  assert.equal(await term({ text: '/clear' }).run(), 'unseen');
});

test('asks: a question of Claude Code, not an answer above the input box', () => {
  assert.ok(asks(TRUST) && asks(PERMISSION));
  assert.ok(!asks(screen('', '  Do you want to switch Local CI on for Demo?')));
  assert.ok(asks(screen('1. Yes', 'Pick one', '\n Enter to select · Esc to cancel')));
  assert.ok(hasInputBox(IDLE) && !hasInputBox(TRUST));
  assert.equal(inputBox(inBox), TEXT);
});

// ---- question cards: the conversation stays visible above them, also with numbered lists of its own
const LIST = '  5. Row 48 is two tickets.\n  6. 3.86 comes due.\n\n  M6b "Background jobs"\n  1. It is too big for one commit.\n  2. It overlaps with M6.\n';
const OPTIONS = '  ❯ 1. Four rows (Recommended)\n       One commit each,\n       in this order.\n    2. Three rows\n       As drafted now.\n';
const FOOT = '\n  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel\n\n\n';
const labels = (a) => a?.options.map((o) => o.label);
test('a card of several questions below an answer with numbered lists', () => {
  const a = screenAsk(`${LIST}\n${RULE}\n  Ask  M6 rows ✔   M6b rows   .tar.zst   Submit\n\n  │ M6 has one row, but the port has none. How should M6 be\n  │ split?\n${OPTIONS}    3. Type something else\n${FOOT}`);
  assert.equal(a.question, 'M6 has one row, but the port has none. How should M6 be split?');
  assert.deepEqual(labels(a), ['Four rows (Recommended)', 'Three rows']);
  assert.equal(a.options[0].description, 'One commit each, in this order.');
  assert.deepEqual([a.tabs, a.tabCount, a.cursor, a.typeN], [['M6b rows', '.tar.zst'], 3, 1, 3]);
});
test('a card of one question below a numbered list', () => {
  const a = screenAsk(`${LIST}\n${RULE}\n  Ask · Rows\n\n  │ Split it?\n${OPTIONS}    3. Type something else\n${FOOT}`);
  assert.deepEqual([a.question, labels(a), a.tabCount], ['Split it?', ['Four rows (Recommended)', 'Three rows'], 0]);
});
test('a card without a tab line (older versions) below a numbered list', () => {
  const a = screenAsk(`${LIST}\n${RULE}\n\nSplit it?\n\n${OPTIONS}    3. Type something.\n${RULE}\n    4. Chat about this\n${FOOT}`);
  assert.deepEqual([a.question, labels(a), a.typeN, a.chat], ['Split it?', ['Four rows (Recommended)', 'Three rows'], 3, 4]);
});
test('several choices and the review of the answers below a numbered list', () => {
  const m = screenAsk(`${LIST}\n${RULE}\n  Ask  Rows   Checks   Submit\n\n  │ Which checks?\n  ❯ 1. [✔] Lint\n    2. [ ] Tests\n    3. [ ] Type something else\n       Next\n\n  Space to toggle · Esc to cancel\n`);
  assert.deepEqual([m.question, m.multi, labels(m), m.options.map((o) => o.on), m.nextN], ['Which checks?', true, ['Lint', 'Tests'], [true, false], 4]);
  const r = screenAsk(`${LIST}\n${RULE}\n  Ask  Rows ✔   Checks ✔   Submit\n\n  Rows → Four rows\n\n  ❯ 1. Submit answers\n    2. Cancel\n${FOOT}`);
  assert.deepEqual([r.kind, r.detail, labels(r)], ['review', 'Rows → Four rows', ['Submit answers', 'Cancel']]);
});
test('a permission below a numbered list, and no card while the input box is there', () => {
  assert.deepEqual([screenAsk(LIST + PERMISSION).kind, labels(screenAsk(LIST + PERMISSION))], ['permission', ['Yes', 'No']]);
  assert.equal(screenAsk(screen('', LIST)), null);
});
