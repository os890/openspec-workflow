// node --test test/  (the icons in the bottom right corner: the functions of index.html, without a browser)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const src = html.slice(html.indexOf('function pipFixes('), html.indexOf('let pipDockShown'));
const items = new Function('pipDockProj', `${src}; return pipDockItems;`)((s) => s?.projectId || null);
const sids = (...a) => items(...a).map((x) => `${x.fix ? 'fix' : 'main'}:${x.sid ?? x.kind}`);
const docked = [{ sid: 'main-1', projectId: 'app', label: 'M6' }, { sid: 'other', projectId: 'blog', label: 'x' }];
const gateFixes = [{ milestone: 'M5.1', project: 'app--m5-1', main: 'app' }];
const fix = { sessionId: 'fix-1', projectId: 'app--m5-1', startedAt: 5 };
const onMain = { gateFixes, sessions: [{ sessionId: 'main-1' }], elsewhere: [fix] };
const onFix = { gateFixes, sessions: [{ ...fix, projectId: undefined }], elsewhere: [{ sessionId: 'main-1', projectId: 'app' }] };

test('without a gate fix: only the icon of the project shown', () => {
  assert.deepEqual(sids(docked, 'app', { sessions: [], elsewhere: [fix] }), ['main:main-1']);
  assert.deepEqual(sids(docked, null, null), []);
});
test('a running gate fix gets its icon above the main one, on both pages', () => {
  assert.deepEqual(sids(docked, 'app', onMain), ['main:main-1', 'fix:fix-1']);
  assert.deepEqual(sids(docked, 'app--m5-1', onFix), ['main:main-1', 'fix:fix-1']);
  assert.deepEqual(sids([], 'app', onMain), ['fix:fix-1']);
});
test('not on other projects, not once the session has ended, not while it is popped out', () => {
  assert.deepEqual(sids(docked, 'blog', { gateFixes: [], sessions: [], elsewhere: [fix] }), ['main:other']);
  assert.deepEqual(sids(docked, 'app', { ...onMain, elsewhere: [{ ...fix, ended: true }] }), ['main:main-1']);
  assert.deepEqual(sids(docked, 'app', onMain, 'fix-1'), ['main:main-1']);
});
test('a fix that another one took over has no icon; its page still shows the main one', () => {
  const over = [{ ...gateFixes[0], over: true }];
  assert.deepEqual(sids(docked, 'app', { ...onMain, gateFixes: over }), ['main:main-1']);
  assert.deepEqual(sids(docked, 'app--m5-1', { ...onFix, gateFixes: over }), ['main:main-1']);
});
test('an idle gate fix can be removed, until it works again', () => {
  const fixes = new Function(`${src}; return pipFixes;`)(), idle = { ...fix, waiting: true, since: 7 };
  const shown = (x, off) => fixes({ gateFixes, sessions: [], elsewhere: [x] }, 'app', off).map((f) => f.idle);
  assert.deepEqual([shown(fix, {}), shown(idle, {}), shown(idle, { 'fix-1': 7 })], [[false], [true], []]);
  // it works again; it did, and is idle since later; its sub-agents work, or a command it started
  assert.deepEqual([shown({ ...idle, waiting: false }, { 'fix-1': 7 }), shown({ ...idle, since: 9 }, { 'fix-1': 7 }), shown({ ...idle, agentsWorking: 1 }, { 'fix-1': 7 }), shown({ ...idle, shell: true }, { 'fix-1': 7 })], [[false], [true], [false], [false]]);
});
test('the latest session of a worktree; one minimized there before is not shown twice; its other panels stay', () => {
  const view = { ...onMain, elsewhere: [fix, { ...fix, sessionId: 'fix-2', startedAt: 9 }] };
  assert.deepEqual(sids(docked, 'app', view), ['main:main-1', 'fix:fix-2']);
  assert.deepEqual(sids([...docked, { sid: 'fix-1', projectId: 'app--m5-1' }], 'app--m5-1', onFix), ['main:main-1', 'fix:fix-1']);
  assert.deepEqual(sids([...docked, { kind: 'chat', projectId: 'app--m5-1' }], 'app--m5-1', onFix), ['main:main-1', 'main:chat', 'fix:fix-1']);
});

test('a session beside the main one (a build Mac is set up) has the orange icon, never the green one', () => {
  const side = { sessionId: 'node-1', side: 'Set up mini', startedAt: 9 }, view = { gateFixes: [], sessions: [{ sessionId: 'main-1' }, side], elsewhere: [] };
  assert.deepEqual(sids(docked, 'app', view), ['main:main-1', 'fix:node-1']);
  assert.deepEqual(sids(docked, 'app', view, 'node-1'), ['main:main-1']); // popped out
  assert.deepEqual(sids(docked, 'app', { ...view, sessions: [{ ...side, ended: true }] }), ['main:main-1']);
  assert.deepEqual(sids(docked, 'app', { ...onMain, sessions: view.sessions }), ['main:main-1', 'fix:fix-1', 'fix:node-1']);
  // a gate fix's worktree: the setup started there does not take the fix's icon
  assert.deepEqual(sids(docked, 'app--m5-1', { ...onFix, sessions: [...onFix.sessions, side] }), ['main:main-1', 'fix:fix-1', 'fix:node-1']);
  // minimized: the main session's icon is kept, also when the setup has ended meanwhile
  const add = html.match(/^const pipDockAdd = .*$/m)[0], saved = [];
  const run = (s) => new Function('pipFixOff', 'pipFixOffSave', 'pipFixes', 'ag', 'PROJECT', 'pipDockRender', 'pipDockSave', 'pipDockList', 'pipDockProj', `${add}; return pipDockAdd;`)(() => ({}), () => {}, () => [], {}, 'app', () => {}, (l) => saved.push(l.map((x) => x.sid)), () => docked, (x) => x.projectId)(s);
  run({ sid: 'node-1', projectId: 'app', side: true }); assert.deepEqual(saved, []);
  run({ sid: 'main-2', projectId: 'app' }); assert.deepEqual(saved, [['other', 'main-2']]);
  const msSide = new Function(`${html.match(/^const msSide = .*$/m)[0]}; return msSide;`)();
  assert.deepEqual([msSide([0, 'Set up the build Mac'], { host: 'mini' }), msSide([0, 'Find large leftovers'], {}), msSide([0, 'Start / continue'], {})], ['Set up mini', 'Find large leftovers', null]);
});

test('the Chat button keeps its width: always a dot, and the board writes what the chat itself writes', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const src = page.slice(page.indexOf('function chatBtnHtml('), page.indexOf('function updateAgentBtn('));
  const button = (jobs, seen = []) => new Function('ag', 'alive', 'recentExternal', `${src}; return chatBtnHtml();`)({ view: { jobs, messages: [] } }, (j) => j.alive, () => seen);
  assert.equal(button([]), '<span class="dot"></span>Chat');
  assert.equal(button([{ kind: 'session', alive: true }]), '<span class="dot on"></span>Chat');
  assert.equal(button([], [{ t: Date.now() }]), '<span class="dot on"></span>Chat');
  assert.match(page, /data-chat-btn aria-controls="agent" aria-expanded="\$\{chatShown\(\)\}">\$\{chatBtnHtml\(\)\}</);
});
test('a fix made in the main folder ("Fixed in…") leaves its icon as it is', () => {
  const view = { gateFixes: [{ milestone: 'M5.2', project: 'app', main: 'app', own: true }], sessions: [{ sessionId: 'main-1' }], elsewhere: [] };
  assert.deepEqual(sids(docked, 'app', view), ['main:main-1']);
});
