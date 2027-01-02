// The pictures of the docs, by the sample world they need (see world.mjs).
import { chat, overview, mac, invalid, review, parallel, conflict, decisions, gateRed, cards, terminal, CROP } from './scenes-more.mjs';

const T = 'project=todo-app', W = 'project=team-wiki';
const project = {
  'dashboard-overview': async (p) => { await p.go(T, { h: 1320 }); await p.sleep(3000); await p.shot('dashboard-overview'); },
  'dashboard-board-details': async (p) => { await p.go(T, { h: 860, hash: '#board:add-due-dates' }); await p.shot('dashboard-board-details'); },
  'dashboard-board-focus': async (p) => { await p.go(T, { h: 860, hash: '#board', keep: { 'osd-board-focus': '1' } }); await p.shot('dashboard-board-focus'); },
  'dashboard-backlog': async (p) => { await p.go(T, { h: 860, hash: '#board:add-projects', keep: { 'osd-board-view': 'backlog' } }); await p.shot('dashboard-backlog'); },
  'dashboard-validation-pass': async (p) => { await p.go(T, { h: 1000 }); await p.click('[data-tab="validation"]'); await p.shot('dashboard-validation-pass', CROP); },
  'dashboard-git-history': async (p) => { await p.go(T); await p.click('#git-btn'); await p.click('[data-gh-max]'); await p.run("[...document.querySelectorAll('#githist [data-gh]')].find((e) => /Merge branch/.test(e.textContent)).click()"); await p.sleep(900); await p.shot('dashboard-git-history'); },
};
const styles = [{}, {}];
for (const [s, themes, boards] of [['flat', ['light', 'dark']], ['glass', ['dark']], ['clay', ['light', 'dark']], ['paper', ['light', 'dark'], 1], ['whiteboard', ['light', 'dark'], 1], ['blackboard', [''], 1], ['notebook', ['light', 'dark']], ['matrix', ['']], ['terminal', ['']], ['comic', ['light', 'dark']]])
  for (const t of themes) {
    const end = t ? `-${t}` : '', o = { style: s, theme: t || 'dark' };
    styles[/^[a-g,p]/.test(s) ? 0 : 1][`style-${s}${end}`] = async (p) => { await p.go(T, { h: 1320, ...o }); await p.shot(`style-${s}${end}`); };
    if (boards) styles[/^[a-g,p]/.test(s) ? 0 : 1][`style-${s}-board${end}`] = async (p) => { await p.go(T, { h: 860, hash: '#board', ...o }); await p.shot(`style-${s}-board${end}`); };
  }
const toCharts = async (p, h = 1000) => { await p.go(W, { h, hash: '#board', keep: { 'osd-board-view': 'charts' } }); await p.has('[data-chart=gantt] rect[data-act]', 15000); await p.sleep(1200); };
const charts = {
  'dashboard-charts': async (p) => { await toCharts(p); await p.tall(); await p.tall(); await p.shot('dashboard-charts'); },
  'dashboard-code': async (p) => { await toCharts(p); await p.tall(); await p.tall(); const y = await p.run("const h = [...document.querySelectorAll('h2, h3')].find((x) => x.textContent.trim() === 'Code'); return [h.getBoundingClientRect().y, innerHeight]"); await p.shotAt('dashboard-code', { x: 0, y: y[0] - 14, width: 1440, height: y[1] - y[0] + 14 }); },
  'dashboard-activity': async (p) => { await toCharts(p); await p.run("document.querySelector('[data-chart=gantt]').closest('.ch-card').scrollIntoView({ block: 'center' })"); await p.mouse('[data-chart=gantt] rect[data-act=add-page-history][data-tip]', { press: true }); await p.has('#activity[open]'); await p.away(); await p.shot('dashboard-activity', { sel: '#activity', pad: 24 }); },
  'dashboard-time-travel': async (p) => { await p.go(W); await p.click('#git-btn'); await p.sleep(600); await p.run("travelTo([...document.querySelectorAll('#githist [data-gh]')].find((e) => /missing links/i.test(e.textContent)).dataset.gh)"); await p.sleep(1500); await p.shot('dashboard-time-travel'); },
  'dashboard-cycle-time': async (p) => { await toCharts(p); await p.run("const c = document.querySelector('[data-chart=gantt]').closest('.ch-card'); [...c.querySelectorAll('details.ch-data')].find((d) => /Details/.test(d.textContent)).open = true"); await p.tall(); await p.tall(); await p.run("document.querySelector('[data-chart=gantt]').closest('.ch-card').id = 'the-card'"); await p.shot('dashboard-cycle-time', { sel: '#the-card' }); },
};
const three = ['todo-app', 'habit-tracker', 'team-wiki'];
export const GROUPS = {
  project: { scenes: project },
  styles1: { scenes: styles[0] },
  styles2: { scenes: styles[1] },
  chat: { world: ['draft'], scenes: chat },
  overview: { world: ['older'], projects: three, scenes: overview },
  mac: { projects: three, scenes: mac },
  invalid: { world: ['invalid'], scenes: invalid },
  review: { world: ['review'], scenes: review },
  parallel: { world: ['parallel'], scenes: parallel },
  conflict: { world: ['review', 'conflict'], scenes: conflict },
  decisions: { world: ['decisions'], scenes: decisions },
  gateRed: { world: ['gate-red'], projects: ['team-wiki'], scenes: gateRed },
  cards: { world: ['cards'], projects: three, scenes: cards },
  terminal: { world: ['sessions'], scenes: terminal },
  charts: { projects: ['team-wiki'], scenes: charts },
};
