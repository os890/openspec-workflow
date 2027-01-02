// The pictures with the chat, the overview and its dialogs, reviews and parallel milestones (see scenes.mjs).
import { sid } from './lib.mjs';
import { SAID } from './sessions.mjs';

const T = 'project=todo-app', MAX = { 'osd-np-max': '1' };
const last = (p) => p.run("const th = document.getElementById('ag-thread'); th.scrollTop = th.scrollHeight");

// ---- the chat: questions asked through the API, answered by the stand-in (answers.mjs)
const TASKS = '[About the tasks of the change add-due-dates: openspec/changes/add-due-dates/tasks.md]';
const answered = (p, test) => p.until(`(async () => { const v = await (await fetch('/api/agent?${T}')).json(), j = v.jobs.filter((x) => ${test}).at(-1); return !!j && ['idle', 'done'].includes(j.status); })()`, 15000);
const say = async (p, text, mode = 'assistant') => { await p.api(`/api/agent/chat?${T}`, { text, mode }); await p.sleep(300); await answered(p, `x.kind === 'chat' && (x.mode ?? 'assistant') === '${mode}'`); };
const DRAFT = `# Proposal

## Why

Power users want to manage the list without the mouse.

## What Changes

- \`n\` adds a todo, \`x\` completes it, \`j\`/\`k\` move the selection.
- \`?\` shows the shortcuts.

## Capabilities

### New Capabilities
- \`web/shortcuts\`: keys for the list.
`;
export const chat = {
  'dashboard-board': async (p) => { await p.go(T, { h: 773, hash: '#board' }); await p.shot('dashboard-board'); },
  'dashboard-chat-max': async (p) => {
    await p.go(T); await say(p, 'What is left in the current milestone, and what would you do next? A short list.');
    await p.go(`${T}&panel=chat`, { h: 813, keep: { 'osd-chat-max': '1' } }); await p.shot('dashboard-chat-max');
  },
  'dashboard-inline-chat': async (p) => { await p.go(T); await say(p, `${TASKS} How would you test this one? One sentence.`); await p.go(T, { h: 1600 }); await p.shot('dashboard-inline-chat', { sel: '.ic', pad: [10, 110, 10, 10] }); },
  'dashboard-chat': async (p) => { await p.go(`${T}&panel=chat`, { h: 813, hash: '#board' }); await last(p); await p.shot('dashboard-chat'); },
  'dashboard-chat-reactions': async (p) => { await p.go(`${T}&panel=chat`, { h: 820 }); await p.run("[...document.querySelectorAll('[data-rx-more]')].at(-1).click()"); await last(p); await p.shot('dashboard-chat-reactions', { sel: '#agent' }); },
  'dashboard-quick-messages': async (p) => { await p.go(`${T}&panel=chat`, { h: 820 }); await p.click('[data-qk-more]'); await p.shot('dashboard-quick-messages', { sel: '#agent .ag-compose', pad: [10, 10, 10, 26] }); },
  'dashboard-propose-dialog': async (p) => { await p.go(T); await p.click('[data-ic-propose]'); await p.click('[data-pd-chip]'); await p.shot('dashboard-propose-dialog', { sel: '#propose' }); },
  'dashboard-propose-update': async (p) => {
    await p.go(T); await p.click('[data-tab="design"]'); await p.fill('.ic-text', 'Add a risk about daylight saving time to the Risks section');
    await p.click('[data-ic-propose]'); await p.click('[data-pd-go]'); await p.has('#propose .ed-diff .ed-l', 12000); await p.shot('dashboard-propose-update', { sel: '#propose' });
  },
  'dashboard-brainstorm': async (p) => {
    await p.go(T); await say(p, 'Keyboard shortcuts for the list would be nice. What do we need?', 'brainstorm'); await say(p, 'Sounds good. Keep it small, go with your suggestions and write the ticket.', 'brainstorm');
    await p.go(`${T}&panel=chat&convo=brainstorm`, { h: 813, hash: '#board', keep: { 'osd-board-view': 'backlog' } }); await last(p); await p.shot('dashboard-brainstorm');
  },
  'dashboard-backlog-new': async (p) => {
    await p.go(T, { hash: '#board', keep: { 'osd-board-view': 'backlog' } }); await p.click('[data-nt-open]');
    for (const [k, v] of [['name', 'add-keyboard-shortcuts'], ['area', 'web'], ['goal', 'Keyboard shortcuts for adding, completing and moving todos'], ['body', DRAFT]]) await p.fill(`[data-nt="${k}"]`, v);
    await p.shot('dashboard-backlog-new');
  },
  'dashboard-ticket-agent': async (p) => {
    await p.go(T); await p.api(`/api/agent/ask?${T}`, { change: 'add-due-dates', question: 'Which spec scenarios of this ticket are not covered by a test task yet? Short list.' }); await answered(p, "x.kind === 'ask'");
    await p.go(`${T}&panel=ticket:add-due-dates`, { h: 813 }); await p.shot('dashboard-ticket-agent');
  },
};

// ---- the overview, its dialogs, and projects to onboard
const disc = (p, action, more) => p.api('/api/discover', { action, ...more }), scan = (p) => disc(p, 'scan', { path: '~/code' });
const said = (p, text) => p.until(`(async () => { const d = (await (await fetch('/api/projects')).json()).discovery; return [...d.candidates, ...d.newChats].flatMap((c) => c.jobs).some((j) => j.status === 'idle' && JSON.stringify(j.log).includes(${JSON.stringify(text)})); })()`, 15000);
const settings = (tab, h) => async (p) => { await p.go('overview', { h }); await p.click('#settings-btn'); await p.click(`[data-set-tab="${tab}"]`); await p.sleep(1500); await p.shot(`dashboard-settings-${tab}`, { sel: '#settings' }); };
const digest = async (p, days = '1') => { await p.go('overview', { h: 1400, keep: { 'osd-digest-days': days } }); await p.has('.digest [data-dg-write]', 10000); };
const newProject = async (p) => { await p.go('overview', { h: 813, keep: MAX }); await p.click('[data-np-open]'); await p.sleep(500); };
export const overview = {
  'dashboard-projects': async (p) => { await p.go('overview'); await scan(p); await p.go('overview', { h: 1560 }); await p.sleep(2500); await p.shot('dashboard-projects'); },
  'dashboard-digest-claude': async (p) => { await digest(p); await p.run("document.querySelectorAll('.dg-notes').forEach((d) => { d.open = true; })"); await p.shot('dashboard-digest-claude', { sel: '.digest', pad: 12 }); },
  'dashboard-digest': async (p) => { await digest(p, '7'); await p.click('[data-dg-write]'); await p.until('/written by Claude/i.test(document.body.innerText)', 12000); await p.shot('dashboard-digest', { sel: '.digest', pad: 12 }); },
  'dashboard-settings-models': settings('models', 900),
  'dashboard-settings-podman': settings('podman', 800),
  'dashboard-settings-write': settings('write', 900),
  'dashboard-settings-texts': settings('texts', 900),
  'dashboard-usage': async (p) => { await p.go('overview', { h: 1400 }); await p.click('#usage-btn'); await p.has('#usage .us-totals', 10000); await p.shot('dashboard-usage', { sel: '#usage' }); },
  'dashboard-discover-chat': async (p) => {
    await p.go('overview'); await scan(p); await disc(p, 'chat', { path: `${p.home}/code/invoice-service`, text: 'Is this worth onboarding? Three short sentences.' }); await said(p, 'Onboard it');
    await p.go('overview', { h: 813 }); await p.run(`openScout('${p.home}/code/invoice-service')`); await p.shot('dashboard-discover-chat');
  },
  'dashboard-onboarding-progress': async (p) => { await p.go('overview'); await scan(p); await disc(p, 'onboard', { path: `${p.home}/code/mobile-app` }); await p.sleep(2500); await p.go('overview'); await p.click('[data-onb-show]'); await p.shot('dashboard-onboarding-progress'); },
  'dashboard-new-project': async (p) => {
    await p.go('overview'); await disc(p, 'newchat', { parent: '~/code', text: 'A small reading list for our team: anyone can add a link with tags, and everybody sees what they have not read yet. For about ten people.' }); await said(p, 'Three questions');
    await disc(p, 'newchat', { parent: '~/code', text: 'Sounds good. Go with your suggestions and show me the project.' }); await said(p, 'team-reading-list');
    await newProject(p); await last(p); await p.shot('dashboard-new-project');
  },
  'dashboard-new-project-expert': async (p) => { await newProject(p); await p.run("document.querySelector('[data-np-fresh]')?.click()"); await p.click('[data-xp-toggle]'); await p.resize(1440, 1000); await p.shot('dashboard-new-project-expert'); },
  'dashboard-new-project-containers': async (p) => {
    await p.go('overview'); await disc(p, 'newchat', { fresh: true, parent: '~/code', inventory: true, engine: 'podman', text: 'A small reading list for our team: anyone adds a link, marks it as read and adds a note; every Monday it mails a digest of the new links. A web app for a handful of people. Which services would you use?' }); await said(p, 'mailpit`');
    await newProject(p); await p.run("document.getElementById('ag-thread').scrollTop = 0"); await p.shot('dashboard-new-project-containers');
  },
  'dashboard-archived': async (p) => { await p.go('overview'); await p.api('/api/project', { action: 'archive', project: 'habit-tracker' }); await p.api('/api/project', { action: 'unfollow', project: 'team-wiki' }); await p.go('overview', { h: 1340 }); await p.run("[...document.querySelectorAll('#overview details')].filter((d) => /Archived/.test(d.textContent)).forEach((d) => { d.open = true; })"); await p.shot('dashboard-archived'); },
};

// ---- what needs a Mac or other machines: the page gets made-up answers
const H = 3600e3, ago = (min) => Date.now() - min * 60e3;
const info = { model: 'Apple Mac mini (M4)', os: '15.6', bootT: (Date.now() - 74 * H) / 1000, battery: null, cpus: 10, cpuPct: 61, load: '5.92', memGB: 24, memUsedGB: 14.2, swapGB: 0, pressure: 1, diskGB: 460, freeGB: 212, podman: 'running', containers: 2, vmCpus: 8, vmMemMB: 12288, vmUsedGB: 5.1, running: 1, slots: 2, java: ['21', '25'] };
const second = { ...info, model: 'Apple Mac Studio', cpus: 12, cpuPct: 8, load: '0.90', memGB: 32, memUsedGB: 11.4, diskGB: 994, freeGB: 530, containers: 0, vmUsedGB: 0.6, running: 0, java: ['21'] };
const job = (mode, project, cmd, t, min, code, more) => ({ mode, host: mode === 'remote' ? 'build-m4' : null, root: `/x/${project}`, cmd, t0: ago(t), ...(min ? { t1: ago(t - min), code } : {}), ...more });
const MACS = {
  state: 'busy', on: true, hook: true, key: true, lan: '192.168.1.0/24', checking: false, pairing: null, tasks: [{ id: 1, host: 'studio', title: 'Rust and pnpm', state: 'asked', out: '', t0: ago(1), t1: null }],
  hosts: [{ name: 'build-m4', user: 'build', address: 'build-m4.local', health: { ok: true, ms: 6, t: Date.now(), info } }, { name: 'studio', user: 'sam', address: 'studio.local', node: true, health: { ok: true, ms: 9, t: Date.now(), info: second } }],
  running: [job('remote', 'todo-app', 'pnpm verify', 2)],
  recent: [job('remote', 'todo-app', 'pnpm verify', 44, 3, 0), job('remote', 'habit-tracker', 'pnpm verify', 120, 4, 1), job('failover', 'team-wiki', 'pnpm verify', 290, 7, 0, { reason: 'no build Mac answers' })],
  found: [{ name: 'build-m4', host: 'build-m4.local', kind: 'build' }, { name: 'studio', host: 'studio.local', kind: 'build' }, { name: 'Mac mini', host: 'mac-mini.local', kind: 'node', pair: true, port: 4599 }],
};
const AWAKE = { on: true, since: ago(8), until: ago(-52), display: false, lid: false, ac: true, helper: null, holders: [{ pid: 41, who: 'this dashboard', by: 'dashboard', since: ago(8) }, { pid: 42, who: 'a Claude Code session (while it works)', by: 'claude', since: ago(12) }, { pid: 43, who: 'caffeinate in a terminal (caffeinate -d)', by: 'terminal', since: ago(190), display: true }] };
const LAN = { on: true, write: false };
export const mac = {
  'dashboard-build-macs': async (p) => {
    await p.mock({ '/api/offload': MACS }); await p.go(T, { h: 1400 }); await p.click('#offload-btn'); await p.sleep(600);
    await p.run("const h = [...document.querySelectorAll('#offload-pop .aw-h')].find((e) => /New build Mac/.test(e.textContent)); while (h?.nextSibling) h.nextSibling.remove(); h?.remove()"); // that part is text only
    await p.shot('dashboard-build-macs', { sel: '#offload-pop', pad: [12, 56, 12, 12] });
  },
  'dashboard-awake': async (p) => { await p.mock({ '/api/awake': AWAKE }); await p.go('overview'); await p.click('#awake-btn'); await p.sleep(500); await p.shot('dashboard-awake', { sel: '#awake-pop', pad: 10 }); },
  'dashboard-settings-lan': async (p) => {
    await p.go('overview', { h: 760 }); const v = JSON.parse(await p.run("return (await fetch('/api/settings', { headers: { 'x-osd-token': AGENT_TOKEN } })).text()"));
    v.settings.lan = LAN; v.lan = { ...LAN, links: ['http://192.168.1.20:4590/pair?k=Qx7vR2mPnK4sT9wLcY8aHd3F'], wildcard: false }; // an example, no real key
    await p.mock({ '/api/settings': v }); await p.click('#settings-btn'); await p.click('[data-set-tab="lan"]'); await p.sleep(600); await p.shot('dashboard-settings-lan', { sel: '#settings' });
  },
};

// ---- a change that fails its validation, a milestone on staging, a milestone in parallel
export const CROP = { sel: '#focus', pad: 12 };
export const invalid = { 'dashboard-validation-fail': async (p) => { await p.go(T, { h: 1000 }); await p.click('[data-tab="validation"]'); await p.shot('dashboard-validation-fail', CROP); } };
export const review = {
  'dashboard-review': async (p) => {
    await p.go(T, { h: 873 });
    const note = (line, text) => p.api(`/api/review/comment?${T}`, { branch: 'staging', op: 'add', path: 'src/todo.js', ...(line ? { side: 'new', line } : {}), text, by: 'Sam' });
    await note(null, 'A test for a todo without a due date is missing.'); await note(25, 'Compare dates, not strings: "2026-1-1" would sort wrong. Validate the format when the todo is created.');
    await p.go(T, { h: 873, keep: { 'osd-rv-by': 'Sam' } }); await p.click('[data-rv-open]'); await p.click('[data-rv-file="src/todo.js"]');
    await p.fill('[data-rv-reason]', 'Two points on the due dates, see the comments.'); await p.sleep(500); await p.shot('dashboard-review');
  },
};
export const parallel = {
  'dashboard-parallel-check': async (p) => { await p.go(T, { h: 873 }); await p.run("msGo('M3', 0)"); await p.has('.pl-pick', 8000); await p.run("document.querySelectorAll('.pl-pick details').forEach((d) => { d.open = true; })"); await p.shot('dashboard-parallel-check'); },
};
export const conflict = { 'dashboard-conflict': async (p) => { await p.go(T); await p.has('[data-rv-resolve]', 10000); await p.shot('dashboard-conflict', { sel: '.rv-banner', pad: 14 }); } };
export const decisions = { 'dashboard-decisions': async (p) => { await p.go(T, { h: 1100 }); await p.click('[data-dc-open]', 10000); await p.shot('dashboard-decisions', { sel: '#decisions' }); } };
export const gateRed = { 'dashboard-gate-red': async (p) => { await p.go('project=team-wiki', { h: 1100 }); await p.has('.ci-banner.red .ci-fail', 10000); await p.shot('dashboard-gate-red', { sel: '.ci-banner', pad: 14 }); } };
export const cards = { 'dashboard-cards': async (p) => { await p.go('overview', { h: 1000 }); await p.has('.ov-sess.gate', 20000); await p.until("/full gate running.*%/.test(document.querySelector('.ov-sess.gate').textContent)", 20000); await p.has('.ov-sess.blocked', 10000); await p.sleep(3000); await p.shot('dashboard-cards', { sel: '.ov-grid', pad: 14 }); } };
// the load of the computer: a made-up curve
const wave = (i, base, by, every) => base + by * Math.sin(i / every) + (by / 2) * Math.sin(i / 2.3);
const LOAD = () => { const now = Date.now(); return { now, span: 120e3, memTotal: 24 * 2 ** 30, cores: 10, samples: Array.from({ length: 60 }, (_, i) => ({ t: now - (59 - i) * 2000, cpu: Math.round(wave(i, 38, 20, 9)), mem: Math.round(wave(i, 14, 0.5, 14) * 2 ** 30), rx: Math.round(Math.max(2e3, wave(i, 9e5, 7e5, 6))), tx: Math.round(Math.max(1e3, wave(i, 9e4, 5e4, 5))) })) }; };
mac['dashboard-load'] = async (p) => { await p.mock({ '/api/system': LOAD }); await p.go(T, { w: 1200, h: 500, keep: { 'osd-sys': '1' } }); await p.has('#sys .sys-i', 6000); await p.shot('dashboard-load', { sel: 'header', scale: 1.5 }); };

// ---- sessions that run in a terminal (simulated, see sessions.mjs)
const TERM = { look: 1 }, FULL = { 'osd-chat-max': '1' };
// joins a session in write mode; said: what was "typed from the dashboard"
const join = async (p, name, { look = {}, said, q = `${T}&panel=chat`, write = 1, ...o } = {}) => {
  await p.go(`${q}&term=${sid(name)}${write ? '&write=1' : ''}`, { ...o, keep: { 'osd-term-view': JSON.stringify(look), ...o.keep } });
  await p.has('#ag-thread .msg', 10000); if (said) await p.run(`typedHere.add(sqz(${JSON.stringify(said)})); renderAgentLive()`); await p.sleep(1500);
};
const bg = (name, label, projectId = 'todo-app') => ({ sessionId: sid(name), kind: 'term', convo: null, label, projectId, projectLabel: 'todo-app', t: Date.now() });
export const terminal = {
  'dashboard-terminal-session': async (p) => { await join(p, 'read', { said: SAID.next }); await p.shot('dashboard-terminal-session'); },
  'dashboard-terminal-session-only': async (p) => { await join(p, 'invoice', { write: 0 }); await p.shot('dashboard-terminal-session-only'); },
  'dashboard-write-activity': async (p) => { await join(p, 'read', { keep: { 'osd-ag-act': '1' } }); await p.click('#ag-act summary'); await p.shot('dashboard-write-activity', { sel: '#agent', h: 420 }); },
  'dashboard-ask': async (p) => { await join(p, 'ask', { look: TERM, keep: FULL, said: SAID.ask }); await p.has('.ask-card', 8000); await p.shot('dashboard-ask'); },
  'dashboard-agents': async (p) => { await join(p, 'agents', { look: TERM, keep: FULL, said: SAID.agents }); await p.click('[data-sa-fan]'); await p.shot('dashboard-agents'); },
  'dashboard-agent-details': async (p) => { await join(p, 'agents-done', { look: TERM, keep: FULL, said: SAID.agents }); await p.click('[data-sa-open]'); await p.sleep(800); await p.shot('dashboard-agent-details'); },
  'dashboard-open-app': async (p) => { await join(p, 'app', { keep: FULL, said: SAID.app }); await p.shot('dashboard-open-app'); },
  'dashboard-side-by-side': async (p) => { await join(p, 'read', { look: TERM }); await p.click('[data-ag-split]'); await p.sleep(5000); await p.shot('dashboard-side-by-side'); },
  'dashboard-terminal-rain': async (p) => { await join(p, 'plan', { look: { ...TERM, rainAfter: 2 }, keep: FULL, said: SAID.plan, motion: true }); await p.sleep(7000); await p.shot('dashboard-terminal-rain'); },
  'dashboard-background': async (p) => { await p.go(T, { keep: { 'osd-bg': JSON.stringify([bg('ask', 'Plan the storage of the due dates'), bg('app', 'Show overdue todos in red in the list'), bg('ended', 'Update the README: how to start the app')]) } }); await p.sleep(3000); await p.click('#bg-btn'); await p.shot('dashboard-background', { sel: '#bg-pop', pad: [80, 65, 40, 20] }); },
};
