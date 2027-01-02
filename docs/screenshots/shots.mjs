// Takes the pictures of the docs: for each group a sample world of its own (world.mjs), the dashboard on it with the
// stand-ins of bin/, and a headless Chromium that is driven through its DevTools protocol.
//   node --experimental-websocket shots.mjs <output folder> [<regular expression for names>]
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { GROUPS } from './scenes.mjs';

const HERE = import.meta.dirname, [OUT, only = '.'] = process.argv.slice(2), want = new RegExp(only), BASE = process.env.HOME;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(OUT, { recursive: true });

async function until(what, fn, ms = 6000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) { const v = await fn().catch(() => null); if (v) return v; }
  throw new Error(`timeout: ${what}`);
}
async function browser(port, dir) {
  const child = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--force-color-profile=srgb', '--lang=en-US', `--remote-debugging-port=${port}`, `--user-data-dir=${dir}`, 'about:blank'], { stdio: 'ignore', env: { ...process.env, LANGUAGE: 'en_US' } });
  const tab = await until('browser', async () => (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((x) => x.type === 'page'));
  const ws = new WebSocket(tab.webSocketDebuggerUrl); await new Promise((r) => { ws.onopen = r; });
  const calls = new Map(), errors = []; let n = 0, mocks = {};
  const cdp = (method, params = {}) => new Promise((ok, no) => { calls.set(++n, (m) => (m.error ? no(new Error(`${method}: ${m.error.message}`)) : ok(m.result))); ws.send(JSON.stringify({ id: n, method, params })); });
  ws.onmessage = async (e) => {
    const m = JSON.parse(e.data);
    if (m.id) return calls.get(m.id)?.(m);
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Fetch.requestPaused') {
      const { requestId, request } = m.params, mock = mocks[new URL(request.url).pathname];
      if (!mock) return cdp('Fetch.continueRequest', { requestId }).catch(() => {});
      cdp('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: [{ name: 'content-type', value: 'application/json' }], body: Buffer.from(JSON.stringify(typeof mock === 'function' ? mock(request) : mock)).toString('base64') }).catch(() => {});
    }
  };
  await cdp('Runtime.enable'); await cdp('Page.enable');
  const mock = async (x) => { mocks = x; const k = Object.keys(x); await cdp(k.length ? 'Fetch.enable' : 'Fetch.disable', k.length ? { patterns: k.map((u) => ({ urlPattern: `*${u}*` })) } : {}); };
  return { cdp, errors, mock, close: () => child.kill('SIGKILL') };
}

// what a scene works with
function pageOf(b, origin) {
  let size = [1440, 900];
  const q = JSON.stringify;
  const run = async (body) => { // the body of an async function in the page
    const r = await b.cdp('Runtime.evaluate', { expression: `(async () => { ${body} })()`, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(`${body.slice(0, 140)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result.value;
  };
  const ev = (expression) => run(`return (${expression})`);
  const p = {
    run, ev, sleep, mock: b.mock,
    until: (x, ms) => until(x, () => ev(x), ms),
    has: (sel, ms) => until(sel, () => ev(`!!document.querySelector(${q(sel)})`), ms),
    resize: (w, h, scale = 1) => { size = [w, h]; return b.cdp('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: scale, mobile: false }); },
    // opens a page: query, hash, window size, style and theme, what the browser remembers (localStorage), motion
    async go(query = '', { hash = '', w = 1440, h = 900, scale = 1, style = 'glass', theme = 'light', keep = {}, motion = false, wait = 'header' } = {}) {
      await b.cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }, { name: 'prefers-reduced-motion', value: motion ? 'no-preference' : 'reduce' }] });
      await p.resize(w, h, scale);
      await b.cdp('Page.navigate', { url: `${origin}/fonts/fonts.css` });
      await until('page', () => ev('location.pathname === "/fonts/fonts.css" && document.readyState === "complete"'));
      await run(`localStorage.clear(); sessionStorage.clear(); for (const [k, v] of Object.entries(${q({ 'osd-theme': theme, 'osd-style': style, 'osd-sys': '0', ...keep })})) localStorage.setItem(k, v)`);
      await b.cdp('Page.navigate', { url: `${origin}/?${query}${hash}` });
      await until('page', () => ev('location.pathname === "/" && document.readyState === "complete"'));
      await run('await document.fonts.ready'); await p.has(wait); await sleep(1200);
    },
    click: async (sel, ms) => { await p.has(sel, ms); await run(`document.querySelector(${q(sel)}).click()`); await sleep(350); },
    fill: async (sel, text) => { await p.has(sel); await run(`const e = document.querySelector(${q(sel)}); e.focus(); e.value = ${q(text)}; e.dispatchEvent(new Event('input', { bubbles: true }))`); },
    mouse: async (sel, { press = false, at = [0.5, 0.5] } = {}) => {
      const [x, y] = await run(`const r = document.querySelector(${q(sel)}).getBoundingClientRect(); return [r.x + r.width * ${at[0]}, r.y + r.height * ${at[1]}]`);
      const m = (type, more) => b.cdp('Input.dispatchMouseEvent', { type, x, y, button: 'none', ...more });
      await m('mouseMoved'); if (press) { await m('mousePressed', { button: 'left', buttons: 1, clickCount: 1 }); await m('mouseReleased', { button: 'left', clickCount: 1 }); } await sleep(300);
    },
    // a window as high as what scrolls in it, so the picture has all of it
    tall: async (w, extra = 0) => { const h = await run(`return Math.max(innerHeight, ...[...document.querySelectorAll('body *')].filter((e) => e.clientHeight > 300 && /auto|scroll/.test(getComputedStyle(e).overflowY)).map((e) => e.scrollHeight + innerHeight - e.clientHeight))`) + extra; await p.resize(w ?? size[0], Math.ceil(h)); await sleep(700); },
    away: () => b.cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 2, y: 2, button: 'none' }),
    api: (url, body) => run(`const r = await fetch(${q(url)}, { method: 'POST', headers: { 'content-type': 'application/json', 'x-osd-token': AGENT_TOKEN }, body: ${q(q(body))} }); const t = await r.text(); if (!r.ok) throw new Error(t); return t`),
    shotAt: async (name, clip) => { const { data } = await b.cdp('Page.captureScreenshot', { format: 'png', clip: { ...clip, scale: 1 } }); fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64')); console.log(`  ${name}.png`); },
    // sel: only that part (pad: with so much around it, or [left, top, right, bottom]); full: the whole page, not only the window
    async shot(name, { sel, pad = 0, full = false, scale = 1, h } = {}) {
      await sleep(450);
      const [l, t, r, btm] = Array.isArray(pad) ? pad : [pad, pad, pad, pad];
      const box = sel ? await run(`const r = document.querySelector(${q(sel)}).getBoundingClientRect(); return { x: r.x + scrollX - ${l}, y: r.y + scrollY - ${t}, width: r.width + ${l + r}, height: r.height + ${t + btm} }`)
        : full ? { x: 0, y: 0, width: size[0], height: await ev('document.documentElement.scrollHeight') } : { x: 0, y: await ev('scrollY'), width: size[0], height: size[1] };
      if (h) box.height = Math.min(h, box.height);
      const { data } = await b.cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: !!full, clip: { ...box, scale } });
      fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(data, 'base64')); console.log(`  ${name}.png`);
    },
  };
  return p;
}

let failed = 0;
async function group(name, g, i) {
  const scenes = Object.entries(g.scenes).filter(([n]) => g.always?.includes(n) || want.test(n));
  if (!scenes.some(([n]) => want.test(n))) return;
  const home = path.join(BASE, 'w', name), port = 4700 + i;
  fs.rmSync(home, { recursive: true, force: true }); fs.mkdirSync(path.join(home, 'empty'), { recursive: true });
  const env = { ...process.env, HOME: home, XDG_STATE_HOME: path.join(home, '.local/state'), PATH: `${path.join(HERE, 'bin')}:${process.env.PATH}`, OPENSPEC_TELEMETRY: '0', SHELL: '/bin/bash' };
  execFileSync('node', [path.join(HERE, 'world.mjs'), ...(g.world ?? [])], { env, stdio: ['ignore', 'ignore', 'inherit'] });
  const log = fs.openSync(path.join(home, 'server.log'), 'w');
  const server = spawn('node', ['--import', path.join(HERE, 'mac.mjs'), path.join(HERE, '../../tools/openspec-dashboard/server.mjs'), '--agent', '--no-open', `--port=${port}`, `--cli=${process.env.OPENSPEC_CLI_JS ?? 'openspec'}`, `--claude=${path.join(HERE, 'bin/claude')}`,
    ...(g.projects ?? ['todo-app']).map((x) => path.join(home, 'code', x))], { cwd: path.join(home, 'empty'), env, stdio: ['ignore', log, log] });
  const b = await browser(9300 + i, path.join(home, 'chrome'));
  try {
    await until('dashboard', () => fetch(`http://127.0.0.1:${port}/`).then((r) => r.ok), 30000);
    const p = pageOf(b, `http://127.0.0.1:${port}`); p.home = home;
    const later = path.join(home, 'later.json'); await sleep(2500);
    if (fs.existsSync(later)) { const { file, text } = JSON.parse(fs.readFileSync(later, 'utf8')); fs.writeFileSync(file, text); await sleep(1500); }
    let inRow = 0;
    for (const [n, scene] of scenes) {
      if (inRow > 1) { console.log(`  … ${name}: the rest is skipped`); break; }
      try { await b.mock({}); await scene(p); inRow = 0; } catch (e) { failed++; inRow++; console.log(`  ✗ ${name}/${n}: ${e.message}`); await p.shot(`FAILED-${n}`).catch(() => {}); }
      if (b.errors.length) console.log(`  ! ${name}/${n}: ${b.errors.splice(0).join(' | ').slice(0, 400)}`);
    }
  } catch (e) { console.log(fs.readFileSync(path.join(home, 'server.log'), 'utf8').slice(-1500)); throw e; } finally { b.close(); server.kill('SIGTERM'); }
}
const list = Object.entries(GROUPS).map(([n, g], i) => [n, g, i]), t0 = Date.now();
await Promise.all([0, 1, 2].map(async () => { for (let x; (x = list.shift());) await group(...x).catch((e) => { failed++; console.log(`✗ ${x[0]}: ${e.message}`); }); }));
console.log(`${failed ? `${failed} failed` : 'all done'} in ${Math.round((Date.now() - t0) / 1000)} s`);
process.exit(failed ? 1 : 0);
