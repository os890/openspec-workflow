#!/usr/bin/env node
// Claude Code hook for the OpenSpec dashboard — zero dependencies, Node >= 20.
//
//   node agent-hook.mjs install [<project-dir>]     add the hook to <project>/.claude/settings.local.json
//   node agent-hook.mjs uninstall [<project-dir>]   remove it again
//   node agent-hook.mjs                             (run by Claude Code as a hook; reads the hook input on stdin)
//
// Messages sent from the dashboard to a Claude Code session the dashboard did not start (e.g. one running in a
// terminal) wait as files in the project's inbox outside the project:
//   $XDG_STATE_HOME/openspec-dashboard/inbox/<project>-<hash>/pending/*.json
// This hook hands them to the session at its next step: after a tool call or with the next prompt as additional
// context, or, when the session is about to stop, as the reason to continue. Every hook call also leaves a
// heartbeat (sessions/<session-id>.json), so the dashboard can show that a session is active and what it did last,
// and where its transcript is, so the dashboard can show the session live (read-only) when you join it.
// A message can be for one session (joined in the dashboard) or for whichever session takes the next step. While the
// dashboard listens to a joined session (listen/<session-id>.json), the hook waits when that session is about to stop
// until a message comes (or listening ends), so the message continues the session as if it was typed there.
// Sessions started by the dashboard get their messages on stdin instead; for them the hook only records heartbeats.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash, randomBytes } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const STATE_DIR = path.join(process.env.XDG_STATE_HOME || path.join(os.homedir(), '.local', 'state'), 'openspec-dashboard');
const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
export const inboxDir = (root) => {
  const r = real(root);
  return path.join(STATE_DIR, 'inbox', `${path.basename(r)}-${createHash('sha256').update(r).digest('hex').slice(0, 8)}`);
};
export const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop', 'SessionEnd']; // PreToolUse: only AskUserQuestion (its questions)
// the question card a session shows (AskUserQuestion): its questions, written before the terminal shows them, removed
// once it is answered; the terminal shows one question at a time, the dashboard all of them
export const askFile = (root, sid) => path.join(inboxDir(root), 'asks', `${String(sid).replace(/[^\w-]/g, '')}.json`);
// the Stop hook may wait for a message while the dashboard listens; Claude Code ends a hook after its timeout
export const STOP_TIMEOUT = 1800;
const LISTEN_MAX = STOP_TIMEOUT - 30;

export function findProjectRoot(dir) {
  for (let d = real(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'openspec'))) return d;
    if (path.dirname(d) === d) return null;
  }
}

// the folder a session belongs to: the OpenSpec project, or else the folder whose .claude settings hold this hook
// (a folder the dashboard does not follow: "Session only" in its panel)
const hasHook = (d) => ['settings.local.json', 'settings.json'].some((f) => { try { return fs.readFileSync(path.join(d, '.claude', f), 'utf8').includes('agent-hook.mjs'); } catch { return false; } });
export function findHookRoot(dir) {
  const p = findProjectRoot(dir);
  if (p) return p;
  for (let d = real(dir); ; d = path.dirname(d)) {
    if (d !== os.homedir() && hasHook(d)) return d; // ~/.claude/settings.json is the user's global settings, not a folder's
    if (path.dirname(d) === d) return null;
  }
}

const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const writeJson = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v, null, 2) + '\n'); };

// ---------------------------------------------------------------- inbox (also used by server.mjs)
export function queueMessage(root, { change, text, session }) {
  const t = Date.now();
  const msg = { id: `${t}-${randomBytes(3).toString('hex')}`, change: change || null, text, t, session: session || null };
  writeJson(path.join(inboxDir(root), 'pending', `${msg.id}.json`), msg);
  return msg;
}
export function recordDelivered(root, msg) {
  writeJson(path.join(inboxDir(root), 'delivered', `${msg.id}.json`), msg);
}
export function cancelMessage(root, id) {
  if (!/^[\w-]+$/.test(id)) return false;
  try { fs.unlinkSync(path.join(inboxDir(root), 'pending', `${id}.json`)); return true; } catch { return false; }
}
export function readInbox(root, { since = Date.now() - 24 * 3600e3 } = {}) {
  const dir = inboxDir(root);
  const list = (sub) => { try { return fs.readdirSync(path.join(dir, sub)).filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(dir, sub, f))).filter(Boolean); } catch { return []; } };
  const messages = [...list('pending').map((m) => ({ ...m, state: 'queued' })), ...list('delivered').map((m) => ({ ...m, state: 'delivered' }))]
    .filter((m) => m.t >= since).sort((a, b) => b.t - a.t).slice(0, 60);
  const sessions = list('sessions').sort((a, b) => b.t - a.t);
  return { messages, sessions };
}
// Listening: the dashboard follows a joined session and wants messages to continue it even when it is about to stop.
export const listenFile = (root, sid) => path.join(inboxDir(root), 'listen', `${String(sid).replace(/[^\w-]/g, '')}.json`);
export function setListening(root, sid, on) {
  if (on) writeJson(listenFile(root, sid), { until: Date.now() + LISTEN_MAX * 1000 });
  else { try { fs.unlinkSync(listenFile(root, sid)); } catch { /* not listening */ } }
}
const listening = (root, sid) => (readJson(listenFile(root, sid))?.until ?? 0) > Date.now();
// Moves pending messages to delivered/ (a rename, so two hooks never hand out the same message twice). A message for
// one session (joined in the dashboard) only goes to that session.
function takePending(root, sessionId, via) {
  const dir = inboxDir(root);
  let files;
  try { files = fs.readdirSync(path.join(dir, 'pending')).filter((f) => f.endsWith('.json')).sort(); } catch { return []; }
  const out = [];
  for (const f of files) {
    const from = path.join(dir, 'pending', f);
    const forSession = readJson(from)?.session;
    if (forSession && forSession !== sessionId) continue;
    const to = path.join(dir, 'delivered', f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try { fs.renameSync(from, to); } catch { continue; }
    const msg = readJson(to);
    if (!msg) continue;
    Object.assign(msg, { deliveredAt: Date.now(), sessionId, via });
    writeJson(to, msg);
    out.push(msg);
  }
  return out;
}
// messages to a joined session read like what the user types there
export function formatMessages(msgs) {
  if (msgs.every((m) => m.session)) return msgs.length === 1 ? `The user writes (from the OpenSpec dashboard, as if typed here):\n\n${msgs[0].text}`
    : `The user writes (from the OpenSpec dashboard, as if typed here):\n\n${msgs.map((m) => m.text).join('\n\n')}`;
  return formatGeneral(msgs);
}
function formatGeneral(msgs) {
  const one = (m) => `${m.change ? `About the change \`${m.change}\`` : 'About the project'} (sent ${new Date(m.t).toLocaleTimeString()}):\n${m.text}`;
  return `The user sent ${msgs.length === 1 ? 'a message' : `${msgs.length} messages`} from the OpenSpec dashboard while you work. `
    + 'Take it into account at the next sensible point; if it is a question, answer it briefly in your next reply, then continue.\n\n'
    + msgs.map(one).join('\n\n');
}

// ---------------------------------------------------------------- the hook
async function runHook() {
  let raw = '';
  process.stdin.setEncoding('utf8'); // a chunk may end within a character
  for await (const chunk of process.stdin) raw += chunk;
  let input = {};
  try { input = JSON.parse(raw || '{}'); } catch { return; }
  const root = findHookRoot(input.cwd || process.cwd());
  if (!root) return;
  const ev = input.hook_event_name;
  const sid = input.session_id || 'unknown';
  const fromDashboard = process.env.OPENSPEC_DASHBOARD_JOB || null;

  const hb = path.join(inboxDir(root), 'sessions', `${sid.replace(/[^\w-]/g, '')}.json`);
  const prev = readJson(hb) ?? { sessionId: sid, started: Date.now() };
  const beat = (extra = {}) => writeJson(hb, {
    ...prev, t: Date.now(), event: ev, ended: ev === 'SessionEnd',
    tool: ev === 'PostToolUse' ? input.tool_name : prev.tool, dashboardJob: fromDashboard,
    transcript: input.transcript_path || prev.transcript || null, cwd: input.cwd || prev.cwd || null,
    // the label in the dashboard: the last prompt the user typed (not Claude Code's own, like <task-notification>)
    prompt: ev === 'UserPromptSubmit' && input.prompt && !/^\s*</.test(input.prompt) ? String(input.prompt).slice(0, 200) : prev.prompt ?? null,
    waiting: ev === 'Stop' || ev === 'SessionStart', ...extra, // a session that just started (or was resumed) waits for its first prompt
  });
  beat();

  if (ev === 'PreToolUse') { // the matcher lets only AskUserQuestion through
    if (input.tool_name === 'AskUserQuestion' && !input.agent_id) writeJson(askFile(root, sid), { questions: input.tool_input?.questions ?? [], toolUseId: input.tool_use_id ?? null, t: Date.now() });
    return;
  }
  if (['PostToolUse', 'UserPromptSubmit', 'Stop', 'SessionEnd'].includes(ev) && !input.agent_id) { try { fs.unlinkSync(askFile(root, sid)); } catch { /* none open */ } }

  if (fromDashboard || input.agent_id || !['PostToolUse', 'UserPromptSubmit', 'Stop'].includes(ev)) return;
  let msgs = takePending(root, sid, `hook:${ev}`);
  // about to stop while the dashboard listens: wait for a message (the terminal shows the hook running; Esc there
  // takes the session back)
  if (!msgs.length && ev === 'Stop' && listening(root, sid)) {
    const end = Date.now() + LISTEN_MAX * 1000;
    beat({ listening: true });
    while (!msgs.length && Date.now() < end && listening(root, sid)) {
      await new Promise((r) => setTimeout(r, 1000));
      msgs = takePending(root, sid, 'hook:Stop (listening)');
    }
    beat({ listening: false });
  }
  if (!msgs.length) return;
  const text = formatMessages(msgs);
  if (ev === 'Stop') process.stdout.write(JSON.stringify({ decision: 'block', reason: text }));
  else process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: ev, additionalContext: text } }));
}

// ---------------------------------------------------------------- install / uninstall
// a settings file of the user, to change something in it: {} when there is none, an error when it is no valid JSON
// (writing it back would lose all of it). Also for offload.mjs
export function readSettings(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return {}; throw e; }
  if (!text.trim()) return {};
  let v = null, why = 'not an object';
  try { v = JSON.parse(text); } catch (e) { why = e.message; }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw Object.assign(new Error(`${file} is not valid JSON (${why}). Nothing was changed: correct the file, then try again.`), { status: 409 });
  return v;
}
// the entries of an event without our own command; other hooks in the same entry stay
export const withoutHook = (entries, script) => (entries ?? []).flatMap((h) => {
  const all = h.hooks ?? [], hooks = all.filter((x) => !String(x.command ?? '').includes(script));
  return hooks.length === all.length ? [h] : hooks.length ? [{ ...h, hooks }] : [];
});
// writes (or removes) the hook in <root>/.claude/settings.local.json (git-ignored); also used by the dashboard's "Set it up"
export function installHook(root, remove = false) {
  const file = path.join(root, '.claude', 'settings.local.json');
  const settings = readSettings(file);
  const self = fileURLToPath(import.meta.url);
  settings.hooks ??= {};
  for (const ev of HOOK_EVENTS) {
    const kept = withoutHook(settings.hooks[ev], 'agent-hook.mjs');
    if (!remove) kept.push({ ...(ev === 'PostToolUse' ? { matcher: '*' } : ev === 'PreToolUse' ? { matcher: 'AskUserQuestion' } : {}), hooks: [{ type: 'command', command: `node ${JSON.stringify(self)}`, timeout: ev === 'Stop' ? STOP_TIMEOUT : 10 }] });
    if (kept.length) settings.hooks[ev] = kept; else delete settings.hooks[ev];
  }
  if (!Object.keys(settings.hooks).length) delete settings.hooks;
  writeJson(file, settings);
  return file;
}
function install(dir, remove = false) {
  const root = findProjectRoot(dir) ?? real(dir); // a folder without openspec/ works too (its sessions are "Session only")
  const file = installHook(root, remove);
  console.log(`${remove ? 'Removed the dashboard hook from' : 'Added the dashboard hook to'} ${file}`);
  if (!remove) console.log('Sessions started from now on pick it up; a running session needs a restart (or a look at /hooks).');
}

if (process.argv[1] && import.meta.url === pathToFileURL(real(process.argv[1])).href) {
  const [cmd, dir = process.cwd()] = process.argv.slice(2);
  if (cmd === 'install') install(dir);
  else if (cmd === 'uninstall') install(dir, true);
  else await runHook().catch(() => {}); // a hook must never break the session
}
