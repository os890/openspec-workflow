// node --test test/  (what `claude -p /usage` prints, as the usage dialog reads it)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
const parseUsage = new Function(`${server.slice(server.indexOf('function parseUsage('), server.indexOf('// The activity behind the CLI'))}; return parseUsage;`)();
const limits = (text) => parseUsage(text).limits.map((l) => [l.label, l.pct, l.elapsed, l.resets]);

test('all limits are read, with and without the time that has passed', () => {
  assert.deepEqual(limits(`You are currently using your subscription to power your Claude Code usage

Current session: 19% used · 4h 6m of 5h · resets Dec 24 at 3:30pm (Europe/Vienna)
Current week (all models): 26.5% used · day 3 of 7 · resets Dec 29 at 6am (Europe/Vienna)
Current week (Fable): 0% used · resets Dec 29 at 6am (Europe/Vienna)
Current week (other): 0% used
`), [
    ['session', 19, '4h 6m of 5h', 'Dec 24 at 3:30pm (Europe/Vienna)'],
    ['week (all models)', 26.5, 'day 3 of 7', 'Dec 29 at 6am (Europe/Vienna)'],
    ['week (Fable)', 0, null, 'Dec 29 at 6am (Europe/Vienna)'],
    ['week (other)', 0, null, null],
  ]);
});
test('the periods below them are still read', () => {
  const [p] = parseUsage('Current session: 1% used\n\nLast 24h · 1,758 requests · 11 sessions\n  59%  Start fresh · run /clear\n  Top skills: /a 5%, b 1%\n').periods;
  assert.deepEqual([p.requests, p.hints[0].how, p.tops[0].items[1]], [1758, 'run /clear', { name: 'b', pct: 1 }]);
});
