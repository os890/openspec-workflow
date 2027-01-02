#!/usr/bin/env node
// Stands in for Claude Code in the pictures: no model, no account; the answers are made up (answers.mjs).
import fs from 'node:fs';
import readline from 'node:readline';
import { answerFor, USAGE, DIGEST } from "./answers.mjs";
const a = process.argv.slice(2), has = (x) => a.includes(x), out = (x) => process.stdout.write(JSON.stringify(x) + '\n');
if (has('--version')) { console.log('2.1.354 (Claude Code)'); process.exit(0); }
if (a[0] === 'auth') { console.log(JSON.stringify({ loggedIn: true, loginExpiresAt: new Date(Date.now() + 2.2 * 86400e3).toISOString() })); process.exit(0); }
if (has('/usage')) { console.log(USAGE()); process.exit(0); }
if (a[a.indexOf('--output-format') + 1] === 'text') { fs.readFileSync(0); console.log(DIGEST); process.exit(0); }
const sid = a[a.indexOf('--session-id') + 1] ?? a[a.indexOf('--resume') + 1] ?? 'x', sys = a[a.indexOf('--append-system-prompt') + 1] ?? '';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function turn(text) {
  let n = 0;
  for (const s of answerFor(text, sys)) {
    if (s.hang) await new Promise(() => setInterval(() => {}, 1e6)); // still at work in the picture
    const id = s.id ?? `t${Date.now()}${n++}`;
    out({ type: 'assistant', message: { role: 'assistant', content: [s.text ? { type: 'text', text: s.text } : { type: 'tool_use', id, name: s.tool, input: s.input }] } });
    await wait(40);
  }
  const last = answerFor(text, sys).filter((s) => s.text).at(-1)?.text ?? '';
  out({ type: 'result', subtype: 'success', is_error: false, result: last, num_turns: 3, duration_ms: 9000 });
}
out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5-6' });
if (has('--input-format')) for await (const l of readline.createInterface({ input: process.stdin })) { const m = JSON.parse(l); await turn(m.message.content.map((b) => b.text).join('\n')); }
else await turn(fs.readFileSync(0, 'utf8'));
