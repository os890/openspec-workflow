// Small helpers of the sample world: files, git with a clock, simulated Claude Code sessions.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
export const HOME = process.env.HOME, CODE = path.join(HOME, 'code'), CLAUDE = path.join(HOME, '.claude');
export const MIN = 60e3, HOUR = 60 * MIN, DAY = 24 * HOUR, NOW = Date.now();
export const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof text === 'string' ? text : JSON.stringify(text, null, 2)); };
export const read = (file) => fs.readFileSync(file, 'utf8');
export const ymd = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const git = (dir, args, when) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, ...(when ? { GIT_AUTHOR_DATE: new Date(when).toISOString(), GIT_COMMITTER_DATE: new Date(when).toISOString() } : {}) } }).trim();
export const init = (dir) => { fs.mkdirSync(dir, { recursive: true }); git(dir, ['init', '-q', '-b', 'main']); git(dir, ['config', 'user.name', 'Sam']); git(dir, ['config', 'user.email', 'sam@example.invalid']); };
export const commit = (dir, msg, when) => { git(dir, ['add', '-A']); git(dir, ['commit', '-q', '--allow-empty', '-m', msg], when); };
export const sid = (name) => createHash('sha1').update(name).digest('hex').replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-a$4-$5');
const recordDir = (cwd) => path.join(CLAUDE, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
// the lines of a record from short entries: ['user', text], ['text', text], ['tool', name, input, result], ['agent', task, name], ['ask', questions]
function lines(id, cwd, steps, { start, every = 12e3, ctx = 62000, model = 'claude-opus-5-6', open = false }) {
  const out = []; let t = start, n = 0;
  const put = (type, message, more) => { out.push({ type, sessionId: id, cwd, version: '2.1.354', userType: 'external', isSidechain: false, uuid: sid(`${id} ${n}`), timestamp: new Date(t).toISOString(), message, ...more }); t += every; n++; };
  const say = (content, stop) => put('assistant', { id: `msg_${id.slice(0, 6)}${n}`, role: 'assistant', model, content: [content], stop_reason: stop, usage: { input_tokens: 4, output_tokens: 300, cache_creation_input_tokens: 900, cache_read_input_tokens: ctx + n * 700 } });
  steps.forEach(([kind, a, b, c], i) => {
    const use = `toolu_${id.slice(0, 8)}${i}`;
    if (kind === 'user') put('user', { role: 'user', content: a });
    else if (kind === 'text') say({ type: 'text', text: a }, 'end_turn');
    else {
      const [name, input, result] = kind === 'agent' ? ['Agent', { description: a, prompt: a, subagent_type: 'general-purpose', run_in_background: true }, 'The agent works in the background.'] : kind === 'ask' ? ['AskUserQuestion', { questions: a }, null] : [a, b, c ?? 'ok'];
      say({ type: 'tool_use', id: kind === 'agent' ? b : use, name, input }, 'tool_use');
      if (result != null && !(open && i === steps.length - 1)) put('user', { role: 'user', content: [{ type: 'tool_result', tool_use_id: kind === 'agent' ? b : use, content: result }] });
    }
  });
  return out.map((x) => JSON.stringify(x)).join('\n') + '\n';
}
// a running session: its record, a living process for its pid, and what its Terminal tab shows
export function session(name, cwd, steps, { status = 'idle', ago = 6 * MIN, screen = null, ended = false, agents = [], version = '2.1.354', typeable = true, ...more } = {}) {
  const id = sid(name), start = NOW - ago - steps.length * 12e3, file = path.join(recordDir(cwd), `${id}.jsonl`);
  write(file, lines(id, cwd, steps, { start, ...more }));
  for (const a of agents) {
    const base = path.join(recordDir(cwd), id, 'subagents', `agent-${sid(a.task).replace(/-/g, '').slice(0, 17)}`);
    write(`${base}.jsonl`, lines(id, cwd, a.steps, { start: NOW - (a.ago ?? ago), every: a.every ?? 9e3, open: !a.done }));
    write(`${base}.meta.json`, { agentType: a.type ?? 'general-purpose', description: a.task, toolUseId: a.use, requestShape: 'background', ...(a.done ? { finished: true } : {}) });
  }
  if (ended) return { id, file };
  const p = spawn('sleep', ['7200'], { stdio: 'ignore', detached: true }); p.unref();
  write(path.join(CLAUDE, 'sessions', `${p.pid}.json`), { pid: p.pid, sessionId: id, cwd, kind: 'interactive', status, version, startedAt: start, updatedAt: NOW - ago, statusUpdatedAt: NOW - ago });
  if (typeable) write(path.join(HOME, '.screens', `${p.pid}.on`), '');
  if (screen) write(path.join(HOME, '.screens', String(p.pid)), screen);
  return { id, file, pid: p.pid };
}
