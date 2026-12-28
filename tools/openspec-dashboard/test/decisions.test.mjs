// node --test test/  (decisions a session made on its own: the file, the review of them, and the box on the board)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as decisions from '../decisions.mjs';
import { parseRoadmap, milestoneOf, followUpOf, ensureFollowUp, completeFollowUp } from '../roadmap.mjs';

const tpl = fs.readFileSync(new URL('../../../skills/openspec-ticket-workflow/references/templates.md', import.meta.url), 'utf8');
const one = tpl.match(/```markdown\n(# Decisions to review[\s\S]*?)```/)[1];
const MD = `${one}\n## D2: Which key opens it?\n\n- Status: open\n- Origin: your answer, for now\n- Decided: Cmd+T,\n  as in other editors.\n\nA free note stays.\n`;
const write = (f, t) => fs.promises.writeFile(f, t);
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-dc-'));
  fs.mkdirSync(path.join(root, 'openspec', 'decisions'), { recursive: true });
  fs.writeFileSync(path.join(root, 'openspec', 'decisions', 'M5.md'), MD);
  return { root, text: () => fs.readFileSync(path.join(root, 'openspec', 'decisions', 'M5.md'), 'utf8') };
}

test("the form of the skill's template is read, wrapped values too", () => {
  const [a, b] = decisions.parse(MD);
  assert.deepEqual([a.id, a.status, a.ticket, a.followUps], ['D1', 'open', 'add-whisper-transcription', []]);
  for (const k of ['title', 'decided', 'why', 'alternatives', 'later']) assert.ok(a[k], k);
  assert.equal(b.decided, 'Cmd+T, as in other editors.');
  assert.equal(b.origin, 'your answer, for now');
});

test('accept and reject change only their entry; a rejection waits until a follow-up ticket is saved', async () => {
  const { root, text } = project(), at = { file: 'M5', id: 'D2' };
  await assert.rejects(decisions.act(root, { ...at, op: 'reject', text: ' ' }, write), /instead/);
  await assert.rejects(decisions.act(root, { ...at, op: 'follow-up', ticket: 'x' }, write), /not rejected/);
  const r = await decisions.act(root, { ...at, op: 'reject', text: 'No key,\n## D9: only a button' }, write);
  assert.deepEqual([r.status, r.suggestion, decisions.isPending(r)], ['rejected', 'No key, ## D9: only a button', true]);
  await decisions.act(root, { ...at, op: 'follow-up', ticket: 'add-button' }, write);
  const f = await decisions.act(root, { ...at, op: 'follow-up', ticket: 'drop-key' }, write);
  assert.deepEqual([f.followUps, decisions.isPending(f)], [['add-button', 'drop-key'], false]);
  await assert.rejects(decisions.act(root, { ...at, op: 'accept' }, write), /follow-up tickets already/);
  assert.equal((await decisions.act(root, { file: 'M5', id: 'D1', op: 'accept' }, write)).status, 'accepted');
  assert.ok(text().includes('A free note stays.') && text().startsWith('# Decisions to review'));
  const all = await decisions.readAll(path.join(root, 'openspec'));
  assert.deepEqual(all.map((x) => [x.file, x.items.length, x.pending]), [['M5', 2, 0]]);
});

test('a rejected one can still be accepted; unknown entries and paths outside are refused', async () => {
  const { root } = project();
  await decisions.act(root, { file: 'M5', id: 'D1', op: 'reject', text: 'discard it' }, write);
  const a = await decisions.act(root, { file: 'M5', id: 'D1', op: 'accept' }, write);
  assert.deepEqual([a.status, a.suggestion], ['accepted', undefined]);
  await assert.rejects(decisions.act(root, { file: 'M5', id: 'D7', op: 'accept' }, write), /No decision/);
  await assert.rejects(decisions.act(root, { file: '../M5', id: 'D1', op: 'accept' }, write), /Which decisions/);
  assert.deepEqual(await decisions.readAll(path.join(root, 'nothing')), []);
});

test('the follow-up milestone: planned right below, once, with the next free letter; complete when nothing came out of it', () => {
  const rm = '| Order | Change | Area | Depends on | Goal |\n|---|---|---|---|---|\n| 1 | `a` | x | — | A |\n| 2 | `b` | x | 1 | B |\n\n- **M5 "Whisper" ** no\n- **M5 "Whisper"** (1; in progress): one\n  two\n- **M5b "Other"** (2; planned): three\n';
  const a = ensureFollowUp(rm, 'M5'), ms = (md) => parseRoadmap(md).milestones.map((m) => [m.id, m.title, m.from, m.status]);
  assert.equal(a.id, 'M5c');
  assert.deepEqual(ms(a.md), [['M5', 'Whisper', 1, 'in progress'], ['M5c', 'Follow-up of M5', null, 'planned'], ['M5b', 'Other', 2, 'planned']]);
  assert.equal(ensureFollowUp(a.md, 'M5').md, a.md);
  assert.equal(ensureFollowUp(rm, 'M9'), null);
  const done = completeFollowUp(a.md, 'M5');
  assert.equal(followUpOf(parseRoadmap(done).milestones, 'M5').status, 'complete');
  assert.equal(ensureFollowUp(done, 'M5').md, a.md); // a new decision opens it again
  const withRow = a.md.replace('(no rows; planned)', '(1a; planned)').replace('| 2 |', '| 1a | `c` | x | — | C |\n| 2 |');
  assert.equal(milestoneOf(parseRoadmap(withRow).milestones, '1a').id, 'M5c');
  assert.equal(completeFollowUp(withRow, 'M5'), withRow);
  const form = fs.readFileSync(new URL('../../../skills/openspec-ticket-workflow/SKILL.md', import.meta.url), 'utf8').match(/ *- \*\*M5b "Follow-up of M5"\*\*.*\n.*\n/)[0].replace(/^  /gm, '');
  assert.equal(ensureFollowUp('- **M5 "W"** (1; planned): x\n', 'M5').md, `- **M5 "W"** (1; planned): x\n${form}`); // the skill's form
});

test('the review waits until the milestone is handed over; server and page agree', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const page = new Function(`${html.slice(html.indexOf('const dcReady ='), html.indexOf('const dcPending ='))}; return dcReady;`)();
  const on = (milestones, approved = []) => ({ branches: [{ milestones, approved: approved.map((x) => ({ milestones: [x] })) }] });
  const m = (...x) => x.map(([id, status]) => ({ id, status }));
  for (const [want, s, file = 'M5'] of [
    [false, { milestones: m(['M5', 'in progress']) }],
    [false, { milestones: m(['M5', 'in progress']), review: on([]) }],
    [false, { milestones: m(['M5', 'in review']), review: on([]) }], // status set, not merged into staging yet
    [true, { milestones: m(['M5', 'in review']), review: on(['M5']) }],
    [true, { milestones: m(['M5', 'in review']), review: on([], ['M5']) }],
    [true, { milestones: m(['M5', 'in review']) }], // no review branch
    [true, { milestones: m(['M5', 'complete']), review: on([]) }],
    [false, { milestones: m(['M5', 'in review'], ['M5.1', 'rework']), review: on(['M5']) }],
    [true, { milestones: m(['M5', 'in review'], ['M5.1', 'in review']), review: on(['M5', 'M5.1']) }],
    [false, { milestones: m(['M5', null]), changes: [{ milestone: 'M5', status: 'archived' }, { milestone: 'M5', status: 'proposed' }] }], // no statuses
    [true, { milestones: m(['M5', null]), changes: [{ milestone: 'M5', status: 'archived' }] }],
    [true, { milestones: [], changes: [{ name: 'a', status: 'archived' }] }, 'a'],
    [false, { milestones: [], changes: [{ name: 'a', status: 'complete' }] }, 'a'],
  ]) { assert.equal(decisions.isReady(file, s), want, JSON.stringify(s)); assert.equal(page({ ...s }, file), want, JSON.stringify(s)); }
});

test('the board shows the box only while something is open', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const src = html.slice(html.indexOf('const dcReady ='), html.indexOf('function dcDraw()'));
  const { dcBanner, dcItemHtml } = new Function('esc', 'AGENT_TOKEN', `${src}; return { dcBanner, dcItemHtml };`)((s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;'), 't');
  const items = decisions.parse(MD), milestones = [{ id: 'M5', status: 'complete' }];
  assert.equal(dcBanner({ milestones: [{ id: 'M5', status: 'in progress' }], decisions: [{ file: 'M5', items, pending: 2 }] }), '');
  assert.ok(!dcItemHtml('M5', items[0], false).includes('data-dc-act'));
  assert.match(dcBanner({ milestones, decisions: [{ file: 'M5', items, pending: 2 }] }), /2 decisions to review: <b>M5<\/b>/);
  assert.match(dcBanner({ milestones, decisions: [{ file: 'M5', items, pending: 2, followUp: 'M5b' }] }), /<b>M5b<\/b> \(follow-up of M5\)/);
  assert.equal(dcBanner({ decisions: [{ file: 'M5', items, pending: 0 }] }), '');
  assert.equal(dcBanner({}), '');
  assert.match(dcItemHtml('M5', items[0]), /data-dc-act="accept"[\s\S]*data-dc-act="edit"/);
  assert.match(dcItemHtml('M5', { ...items[0], status: 'rejected' }), /data-dc-act="brainstorm"/);
  assert.match(dcItemHtml('M5', items[1]), /Origin<\/dt><dd>your answer, for now/);
  assert.ok(!dcItemHtml('M5', { ...items[0], status: 'accepted' }).includes('data-dc-act'));
});

test('all accepted: committed on staging, only the review; not while something is open, rejected, staged or elsewhere', async () => {
  const { execFileSync } = await import('node:child_process');
  const review = await import('../review.mjs');
  const { root, text } = project(), at = { file: 'M5' }, rm = path.join(root, 'openspec', 'roadmap.md');
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...a], { encoding: 'utf8' }).trim();
  const accept = (id) => decisions.act(root, { ...at, id, op: 'accept' }, write);
  const plan = ensureFollowUp('- **M5 "Whisper"** (1; in review): x\n', 'M5').md;
  fs.writeFileSync(rm, plan); fs.writeFileSync(path.join(root, 'other.txt'), 'a');
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 't'); git('config', 'user.email', 't@example.org');
  git('add', '.'); git('commit', '-q', '-m', 'one');
  await accept('D1');
  assert.equal(await review.commitAccepted(root, 'M5'), null); // no staging
  git('branch', 'staging');
  assert.equal(await review.commitAccepted(root, 'M5'), null); // D2 is open
  await accept('D2');
  assert.match((await review.commitAccepted(root, 'M5')).left, /main is checked out/);
  git('switch', '-q', 'staging');
  fs.writeFileSync(rm, completeFollowUp(plan, 'M5') + '- **M9 "Planned meanwhile"** (9; planned): y\n'); fs.writeFileSync(path.join(root, 'other.txt'), 'b'); fs.writeFileSync(path.join(root, 'new.md'), 'draft');
  git('add', 'openspec/decisions/M5.md');
  assert.match((await review.commitAccepted(root, 'M5')).left, /staged/);
  git('reset', '-q');
  git('add', 'other.txt'); // staged by someone: stays staged, is not committed
  const r = await review.commitAccepted(root, 'M5');
  assert.deepEqual([r.branch, r.commit], ['staging', git('rev-parse', 'staging')]);
  assert.equal(git('log', '-1', '--format=%s'), 'M5b "Follow-up of M5" is complete: decisions D1 and D2 accepted');
  assert.equal(git('show', '--name-only', '--format='), 'openspec/decisions/M5.md\nopenspec/roadmap.md');
  assert.equal(git('show', 'HEAD:openspec/roadmap.md'), completeFollowUp(plan, 'M5').trim());
  assert.equal(git('show', 'HEAD:openspec/decisions/M5.md'), text().trim());
  assert.equal(git('status', '--porcelain'), 'M openspec/roadmap.md\nM  other.txt\n?? new.md'); // (the first line is trimmed)
  assert.deepEqual((await review.status(root)).branches.map((b) => [b.name, b.ahead, b.state]), [['staging', 1, 'in-review']]);
  // merged like an approval; other work on staging is never merged with it
  const m = await review.acceptedMerge(root, r, { milestoneTitles: { M5b: 'Follow-up of M5' } });
  assert.deepEqual([m.main, m.milestones, m.merge], ['main', ['M5b'], git('rev-parse', 'main')]);
  assert.equal(git('log', '-1', '--format=%s', 'main'), 'Approve M5b "Follow-up of M5": merge staging into main');
  assert.equal(git('log', '-1', '--format=%P', 'main').split(' ')[1], r.commit);
  assert.equal((await review.status(root)).branches[0].state, 'none');
  git('commit', '-q', '--allow-empty', '-m', 'not reviewed'); git('commit', '-q', '--allow-empty', '-m', 'decisions');
  assert.match((await review.acceptedMerge(root, { commit: git('rev-parse', 'HEAD'), branch: 'staging' })).waits, /other work/);
  assert.equal(git('rev-parse', 'main'), m.merge);
  assert.equal(await review.commitAccepted(root, 'M5'), null); // nothing new
  fs.appendFileSync(path.join(root, 'openspec', 'decisions', 'M5.md'), '\n## D3: x\n\n- Status: open\n'); git('commit', '-q', '-m', 'D3', '--', 'openspec/decisions/M5.md');
  await decisions.act(root, { ...at, id: 'D3', op: 'reject', text: 'mine' }, write);
  await decisions.act(root, { ...at, id: 'D3', op: 'follow-up', ticket: 'mine' }, write);
  assert.equal(await review.commitAccepted(root, 'M5'), null); // its ticket takes it along
});

test('without staging the review is committed on main, only when asked for and with main checked out', async () => {
  const { execFileSync } = await import('node:child_process');
  const review = await import('../review.mjs');
  const { root } = project(), git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main'); git('config', 'user.name', 't'); git('config', 'user.email', 't@example.org');
  git('add', '.'); git('commit', '-q', '-m', 'one');
  for (const id of ['D1', 'D2']) await decisions.act(root, { file: 'M5', id, op: 'accept' }, write);
  assert.equal(await review.commitAccepted(root, 'M5'), null); // local CI, but no staging yet
  git('switch', '-q', '-c', 'milestone/m6');
  assert.match((await review.commitAccepted(root, 'M5', { direct: true })).left, /milestone\/m6 is checked out, not main/);
  git('switch', '-q', 'main');
  const r = await review.commitAccepted(root, 'M5', { direct: true });
  assert.deepEqual([r.commit, r.branch, r.merged], [git('rev-parse', 'main'), 'main', 'main']);
  assert.equal(git('log', '-1', '--format=%s'), 'Review of M5: decisions D1 and D2 accepted');
});

test('what is reviewed in another checkout is not asked again here, and the board says where it is', () => {
  const md = (...x) => x.map(([id, status, more = '']) => `## ${id}: Q${id}\n\n- Status: ${status}\n- Decided: yes\n${more}`).join('\n');
  const file = (...x) => { const items = decisions.parse(md(...x)); return [{ file: 'M5', items, pending: items.filter(decisions.isPending).length, followUp: 'M5b' }]; };
  const mark = (here, there, where = { worktree: 'm5.1', project: 'app--m5-1' }) => decisions.markElsewhere(here, [{ files: there, ...where }])[0];
  const here = file(['D1', 'open'], ['D2', 'open'], ['D3', 'open'], ['D4', 'accepted']);
  const f = mark(here, file(['D1', 'accepted'], ['D2', 'rejected', '- Follow-up: `t`\n'], ['D3', 'open'], ['D4', 'open']));
  assert.deepEqual([f.pending, f.items.map((x) => x.elsewhere?.status ?? null)], [1, ['accepted', 'rejected', null, null]]);
  // another decision with the same number; rejected in both without a ticket: still to do here
  const other = file(['D1', 'accepted']); other[0].items[0].title = 'Something else';
  assert.equal(mark(file(['D1', 'open']), other).pending, 1);
  assert.equal(mark(file(['D1', 'rejected']), file(['D1', 'rejected'])).pending, 1);
  assert.equal(mark(file(['D1', 'open']), []).pending, 1);

  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const src = html.slice(html.indexOf('const dcAsTasks ='), html.indexOf('function dcDraw()'));
  const { dcBanner, dcItemHtml, dcAsTasks } = new Function('esc', 'AGENT_TOKEN', 'hrefFor', `${src}; return { dcBanner, dcItemHtml, dcAsTasks };`)((s) => String(s), 't', (id) => `/?project=${id}`);
  const s = { milestones: [{ id: 'M5', status: 'complete' }], decisions: [f] }, b = dcBanner(s);
  assert.match(b, /2 decisions of <b>M5<\/b> are reviewed in the worktree m5\.1 already, not merged here yet[\s\S]*href="\/\?project=app--m5-1"/);
  assert.match(b, /1 decision to review: <b>M5b<\/b>/);
  assert.ok(!dcItemHtml('M5', f.items[0]).includes('data-dc-act') && dcItemHtml('M5', f.items[2]).includes('data-dc-act'));
  assert.match(dcItemHtml('M5', f.items[0]), /accepted in the worktree m5\.1, not merged here yet/);
  assert.equal(dcAsTasks(s, 'M5b').length, 2);
  assert.match(b, /data-dc-finish="M5" data-dc-project="app--m5-1"/);
  // a worktree's page: its own answers that the main folder does not have
  const mine = decisions.markUnmerged(file(['D1', 'accepted'], ['D2', 'accepted'], ['D3', 'open']), file(['D1', 'open'], ['D2', 'accepted'], ['D3', 'open']));
  assert.equal(mine[0].unmerged, 1);
  assert.match(dcBanner({ ...s, line: { milestone: 'M6' }, decisions: mine }), /1 reviewed decision of <b>M5<\/b> is not in the main folder yet[\s\S]*data-dc-finish="M5" data-dc-project=""/);
  // the main folder has them, nothing to say
  const w = mark(file(['D1', 'open']), file(['D1', 'accepted']), { worktree: null, project: 'app' });
  assert.equal(dcBanner({ ...s, line: { milestone: 'M6' }, decisions: [w] }), '');
});
