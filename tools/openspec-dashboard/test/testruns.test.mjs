// node --test test/  (what the sessions did when: the session records, and the chart's part)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testIn, testMs, testMarks as marksIn, gateTests, newFile, feed, sessionActivity, split, collect, reviewOf } from '../testruns.mjs';

test('a test command is one that runs, not one that is only named', () => {
  for (const [c, want] of [['cd a && RUST_LOG=x cargo test --workspace | tail', 'cargo test'], ['timeout 60 cargo +nightly llvm-cov', 'cargo +nightly llvm-cov'], ['pnpm --dir desktop run test:unit', 'pnpm --dir desktop run test:unit'],
    ['pnpm exec ng test --watch=false', 'pnpm exec ng test'], ['npx --no vitest run', 'npx --no vitest'], ['bash tools/verify.sh --full', 'bash tools/verify.sh'], ['mvn -q -o test', 'mvn -q -o test'], ['node --test test/', 'node --test']]) assert.equal(testIn(c), want, c);
  // also in a shell that the command starts
  for (const [c, want] of [['bash -c "./test.sh --backend" > a.txt', './test.sh'], ["podman run --rm x sh -c 'cd /app && cargo test --offline'", 'cargo test'], [`bash -c "podman run x sh -c 'cd /app && cargo test \\"a\\"'"`, 'cargo test']]) assert.equal(testIn(c), want, c);
  for (const c of ['cargo test --no-run', `git commit -m "use bash -c './test.sh'"`, 'git commit -m "cargo test is green"', "grep -rn 'x; cargo test' .", 'cat > a <<EOF\ncargo test\nEOF', 'pnpm exec tsc -p tsconfig.test.json', 'pnpm exec eslint test', 'cargo build', 'cat test.sh', undefined]) assert.equal(testIn(c), null, String(c));
});

const at = (s) => new Date(1.79e12 + s * 1000).toISOString(), T = (s) => 1.79e12 + s * 1000;
const says = (s, ...content) => JSON.stringify({ type: 'assistant', timestamp: at(s), message: { content } });
const ran = (sec) => `test result: ok. 3 passed; 0 failed; finished in ${sec}.00s`;
const gets = (s, id, text = ran(1000)) => JSON.stringify({ type: 'user', timestamp: at(s), message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } });
const bash = (id, command) => ({ type: 'tool_use', id, name: 'Bash', input: { command } });
const file = (...ls) => { const f = newFile(); for (const l of ls) feed(f, l); return f; };
const tool = (id, name = 'Read') => ({ type: 'tool_use', id, name, input: {} }), text = { type: 'text', text: 'x' };
const short = (ps) => ps.map((p) => [p.k, (p.t0 - T(0)) / 1000, (p.t1 - T(0)) / 1000]);
const parts = (...fs_) => short(sessionActivity(fs_).parts);
const user = (s, content) => JSON.stringify({ type: 'user', timestamp: at(s), message: { content } });
const note = (s, out) => user(s, `<task-notification><task-id>b12</task-id><output-file>${out}</output-file></task-notification>`);

test('each moment is the model, tests, another command or a question', () => {
  assert.deepEqual(parts(file(user(0, 'go'), says(10, bash('a', 'cargo test')), gets(100, 'a'), says(110, tool('r')), gets(115, 'r'), says(120, tool('q', 'AskUserQuestion')), gets(200, 'q'), says(210, text))),
    [['model', 0, 10], ['test', 10, 100], ['model', 100, 110], ['tool', 110, 115], ['model', 115, 120], ['user', 120, 200], ['model', 200, 210]]);
  // at the same time: once, and what runs comes before the model; a long pause is none of it
  assert.deepEqual(parts(file(user(0, 'go'), says(10, bash('a', 'cargo test'), tool('r')), gets(50, 'r'), gets(80, 'a'), says(2000, text))), [['model', 0, 10], ['test', 10, 80]]);
  assert.deepEqual(split([['tool', 0, 10], ['model', 5, 20], ['user', 15, 30]]).map((p) => [p.k, p.t0, p.t1]), [['tool', 0, 10], ['model', 10, 20], ['user', 20, 30]]);
  // longer than Claude Code lets a command run in front: it waited for a permission, or the computer slept
  assert.deepEqual(parts(file(says(0, bash('b', 'cargo test')), gets(5000, 'b'))), [['test', 0, 120]]);
  const long = (ms) => ({ type: 'tool_use', id: 'l', name: 'Bash', input: { command: 'cargo test', timeout: ms } });
  assert.deepEqual([parts(file(says(0, long(600e3)), gets(610, 'l'))), parts(file(says(0, long(600e3)), gets(900, 'l'))), parts(file(says(0, long(1800e3)), gets(1700, 'l')))], [[['test', 0, 610]], [['test', 0, 600]], [['test', 0, 1700]]]);
  assert.deepEqual(parts(file(says(0, tool('r')), gets(5 * 3600, 'r'))), []); // its session was closed
});
test('a command runs tests by its name, by the result in its output, or when the proxy noted the end of a run', () => {
  const kind = (command, out, ends) => { const f = newFile(); feed(f, says(0, bash('a', command)), ends); feed(f, gets(100, 'a', out), ends); return f.acts.map(([k, , , cmd]) => [k, cmd]); };
  assert.deepEqual(kind('cargo test | tail -1', 'exit 0'), [['test', 'cargo test']]);
  for (const out of ['[ERROR] Tests run: 12, Failures: 1', 'test result: ok. 3 passed', '  39 passed (2.1m)', '\x1b[32m6 passed\x1b[39m (6)', 'ℹ pass 12', 'ok  \texample.com/a\t0.012s', `## tests end ${at(90)}`]) assert.deepEqual(kind('$S/rt.sh A', out), [['test', 'tests in a script']], out);
  for (const out of ['BUILD SUCCESS', 'all 3 steps passed', 'ok', 'the tests passed', '✓ spec/a\nTotals: 27 passed, 0 failed (27 items)', '']) assert.deepEqual(kind('$S/rt.sh A', out), [['tool', undefined]], out);
  assert.deepEqual([kind('zsh all.sh', '', [T(50)]), kind('zsh all.sh', '', [T(-50), T(150)])], [[['test', 'tests in a script']], [['tool', undefined]]]);
});
test('in the background: what the session does meanwhile comes first, then what it waits for', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-tb-')), out = path.join(base, 'b12.output'); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const bg = (command) => [says(0, bash('a', command)), gets(1, 'a', 'Command running in background with ID: b12.'), says(20, tool('e', 'Edit')), gets(21, 'e'), says(60, text)];
  const want = (k) => [[k, 0, 1], ['model', 1, 20], ['tool', 20, 21], ['model', 21, 60], [k, 60, 200]];
  assert.deepEqual(parts(file(...bg('cargo test'), note(200, out))), want('test'));
  assert.deepEqual(parts(file(...bg('$S/all.sh'), note(200, out))), want('tool'));
  fs.writeFileSync(out, ran(40)); assert.deepEqual(parts(file(...bg('$S/all.sh'), note(200, out))), want('test')); // its output says so
  assert.deepEqual(parts(file(...bg('cargo test'))).at(-1), ['model', 21, 60]); // no end known yet
  // a command that only waits is what it waits for
  assert.deepEqual(parts(file(says(0, bash('a', 'cargo test')), gets(1, 'a', 'Command running in background with ID: b12.'), says(5, bash('w', 'sleep 100')), gets(105, 'w', ''), note(110, out))), [['test', 0, 1], ['model', 1, 5], ['test', 5, 110]]);
});
test('sub-agents count while the session has nothing else to do, without their pauses and what is copied into their record', () => {
  const agent = (about, ...ls) => { const f = newFile(about); for (const l of ls) feed(f, l); return f; };
  const main = file(user(0, 'go'), says(10, tool('g', 'Agent')), gets(11, 'g'), says(20, tool('r')), gets(30, 'r'), says(40, text));
  const copied = JSON.stringify({ type: 'attachment', timestamp: at(-300), attachment: { type: 'queued_command', prompt: 'x' } });
  const review = agent('Diff review', copied, user(12, 'Review the diff of OpenSpec change `a`'), says(50, bash('t', 'cargo test')), gets(70, 't'), says(80, text), user(300, 'check again'), says(320, text));
  const docs = agent('Docs', user(75, 'OpenSpec change `a` is implemented'), says(100, text));
  const got = sessionActivity([main, review, docs]);
  assert.deepEqual(short(got.parts), [['model', 0, 10], ['model', 11, 20], ['tool', 20, 30], ['model', 30, 40], ['review', 40, 80], ['agent', 80, 100], ['review', 300, 320]]);
  assert.deepEqual(got.runs.map((r) => [r.k, (r.t0 - T(0)) / 1000, (r.t1 - T(0)) / 1000, r.cmd, r.change]), [['review', 12, 80, 'Diff review', 'a'], ['review', 300, 320, 'Diff review', 'a'], ['agent', 75, 100, undefined, undefined]]);
});
test('a full gate: only the tests themselves count, as their runner says in its log', (t) => {
  for (const [out, want] of [[`   Finished \`test\` profile in 1m 20s\n${ran(12)}\n${ran(3)}`, 15000], [`${ran(12)}\n--\n${ran(12)}`, 12000], ['   Duration  9.50s (transform 2.10s, setup 1s, import 4s, tests 3.20s, environment 5s)', 3200],
    ['   Duration  4.00s (transform 2s, tests 9.00s)', 4000], ['  39 passed (2.1m)', 126000], ['[INFO] Tests run: 4, Failures: 0, Time elapsed: 2.5 s -- in A\n[INFO] Tests run: 1, Failures: 0, Time elapsed: 2.5 s -- in B\n[INFO] Tests run: 5, Failures: 0', 5000],
    ['  duration_ms 70.1\nℹ duration_ms 8200.4', 8200], ['===== 3 passed, 1 failed in 4.20s =====', 4200], ['\x1b[2m   Duration \x1b[22m 2.00s', 2000], ['Finished in 80s', null], ['', null]]) assert.equal(testMs(out), want, out);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-tm-')), out = path.join(base, 'gate.log'); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.writeFileSync(out, ran(40));
  assert.deepEqual(gateTests([{ id: 1, log: out, t0: T(0), t1: T(300) }, { id: 2, log: out, t0: T(0), t1: null }, { id: 3, log: `${out}x`, t0: 1, t1: 2 }]), { 1: [[T(260), T(300)]] });
});
test('a test script prints when its tests start and end: in a gate, exactly that time counts', () => {
  const z = (s) => at(s).replace('.000Z', 'Z'), start = (s) => `## tests start ${z(s)}`, end = (s, from) => `## tests end ${z(s)}${from == null ? '' : ` (started ${z(from)})`}`;
  const of = (out) => marksIn(out, T(0), T(100)).map(([a, b]) => [(a - T(0)) / 1000, (b - T(0)) / 1000]);
  assert.deepEqual(of(`building\n${start(40)}\n${ran(3)}\n${end(70, 40)}`), [[40, 70]]);
  assert.deepEqual(of(`${start(40)}\n${end(70)}`), [[40, 70]]);
  assert.deepEqual(of(end(70, 40)), [[40, 70]]); // a cut output
  assert.deepEqual(of(start(40)), [[40, 100]]); // broke off
  assert.deepEqual(of([start(10), start(20), end(50, 10), end(60, 20), start(80), end(90, 80)].join('\n')), [[10, 60], [80, 90]]); // in parallel
  assert.deepEqual(of(`${end(-500, -600)}\n${end(70, 40)}`), [[40, 70]]); // an older log
  assert.deepEqual(marksIn('## tests end 2026-12-31T02:30:10+0100 (started 2026-12-31T02:30:00+0100)', Date.UTC(2026, 11, 31, 1, 30), Date.UTC(2026, 11, 31, 1, 31)).map(([a, b]) => b - a), [10000]);
});
test('only what is new is read, and what was found stays when a record is deleted', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-tr-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const sid = '11111111-2222-4333-8444-555555555555', rec = path.join(base, 'p', `${sid}.jsonl`), cache = path.join(base, 'state', 'x.json');
  const get = () => collect([{ dir: path.join(base, 'p'), wt: '' }, { dir: path.join(base, 'w'), wt: 'm2-1' }], cache);
  fs.mkdirSync(path.join(base, 'p', sid, 'subagents'), { recursive: true }); fs.mkdirSync(path.join(base, 'w'));
  assert.deepEqual(get(), { parts: [], runs: [] });
  const [a, b] = [says(0, bash('a', 'cargo test')), gets(100, 'a', `grün ${ran(1000)}`)];
  fs.writeFileSync(rec, `${a}\n${b.slice(0, 60)}`); assert.equal(get().runs.length, 0); // a line that is not finished
  fs.appendFileSync(rec, `${b.slice(60)}\n`); assert.equal(get().runs.length, 1);
  fs.writeFileSync(path.join(base, 'p', sid, 'subagents', 'agent-1.jsonl'), `${user(90, 'Look')}\n${says(130, text)}\n`);
  assert.deepEqual(short(get().parts), [['test', 0, 100], ['agent', 100, 130]]);
  fs.writeFileSync(path.join(base, 'w', `${sid}.jsonl`), `${a}\n${b}\n`); assert.deepEqual(get().runs.filter((r) => r.k === 'test').map((r) => r.wt), [undefined, 'm2-1']);
  fs.rmSync(path.join(base, 'p'), { recursive: true }); assert.equal(get().runs.length, 3);
  // kept by an older version: the tests and reviews of a record that is gone stay, the others are read anew
  const gone = (o) => ({ sid, wt: '', runs: [], ...o }), files = { '/gone/1.jsonl': gone({ runs: [{ t0: T(10), t1: T(20), cmd: 'x' }, { t0: 1, t1: 2, timed: false }] }), '/gone/2.jsonl': gone({ review: { cmd: 'Diff review', change: 'a' }, spans: [[T(30), T(40)]] }) };
  fs.writeFileSync(cache, JSON.stringify({ version: 6, files: { ...files, [path.join(base, 'w', `${sid}.jsonl`)]: gone({ runs: [{ t0: 1, t1: 2, cmd: 'old' }] }) } }));
  const again = get();
  assert.deepEqual(short(again.parts.filter((p) => !p.wt)), [['test', 10, 20], ['review', 30, 40]]);
  assert.deepEqual(again.runs.map((r) => r.cmd).sort(), ['Diff review', 'cargo test', 'x']);
});
test('review agents: told from the others by description and prompt, with the change they name', () => {
  const of = (d, p) => { const r = reviewOf(d, p); return r && [r.cmd, r.change]; };
  assert.deepEqual(of('Acceptance check of ticket 1', 'You check whether OpenSpec change `add-x` is done.'), ['Acceptance check', 'add-x']);
  assert.deepEqual(of('', 'Check whether OpenSpec change `add-x` takes the code in a direction that is sound'), ['Long-term check', 'add-x']);
  assert.deepEqual(of('Validate 1zk findings', 'Read rules.txt first'), ['Findings validation', undefined]);
  assert.deepEqual(of('Second diff review, fixes only', 'Look at openspec/changes/add-x/.'), ['Diff review', 'add-x']);
  assert.deepEqual(of('Security review of row 7', 'Do a security review of OpenSpec change `add-x`'), ['Security review', 'add-x']);
  for (const [d, p] of [['1zga review fixes', 'Fix validated review findings of OpenSpec change `add-x`'], ['Docs for the review page', 'You work in /w.'], ['Docs check', 'OpenSpec change `add-x` is implemented'], ['Stage 2: validate names', 'Write the code'], ['Find the parser', 'Where is it?']]) assert.equal(reviewOf(d, p), null, d);
});
const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const { activityByChange, activityMarks, activityPie } = new Function('esc', 'dur', 'tipAttr', 'shareOf', `${html.slice(html.indexOf('function activityByChange('), html.indexOf('// A time axis of `width` pixels'))}; return { activityByChange, activityMarks, activityPie };`)(String, (ms) => `${ms} ms`, () => '', (v, all) => `${100 * v / all} %`);
const p = (k, t0, t1, wt) => ({ k, t0, t1, ...(wt ? { wt } : {}) });
test('the chart: the time of a change adds up, and a moment belongs to the change worked on then', () => {
  const changes = [{ name: 'a', milestone: 'M1' }, { name: 'b', milestone: 'M1' }, { name: 'z', milestone: 'M1' }];
  const times = new Map([['a', { specified: 0, 'in-progress': 10, archived: 50 }], ['b', { specified: 5, 'in-progress': 60 }], ['z', { proposed: 0 }]]);
  const got = activityByChange({ parts: [p('model', 2, 20), p('test', 20, 40), p('review', 45, 55), p('model', 70, 80)], runs: [{ k: 'test', t0: 20, t1: 40 }, { k: 'test', t0: 30, t1: 45 }, { k: 'review', t0: 45, t1: 55, change: 'a' }] }, changes, times, 100);
  assert.deepEqual([got.get('a').sum, got.get('a').other, got.get('a').idle, got.get('a').ran], [{ model: 13, test: 20, review: 5 }, 5, 7, { test: 25, review: 10 }]);
  assert.deepEqual([got.get('b').sum, got.get('b').other, got.get('b').idle], [{ model: 15, review: 5 }, 35, 40]);
  for (const [n, whole] of [['a', 50], ['b', 95]]) { const o = got.get(n); assert.equal(Object.values(o.sum).reduce((x, y) => x + y, 0) + o.other + o.idle, whole); }
  assert.equal(got.has('z'), false);
  assert.equal(activityByChange(null, changes, times, 100).size, 0);
});
test('the chart: a worktree works on its own milestone, the main folder on the others from then on', () => {
  const changes = [{ name: 'a', milestone: 'M1' }, { name: 'c', milestone: 'M2.1' }], times = new Map([['a', { specified: 0, 'in-progress': 0 }], ['c', { specified: 10, 'in-progress': 10 }]]);
  const got = activityByChange({ parts: [p('model', 10, 15), p('model', 20, 60), p('test', 20, 50, 'm2-1')], runs: [] }, changes, times, 100);
  assert.deepEqual([got.get('a').sum, got.get('c').sum], [{ model: 40 }, { model: 5, test: 30 }]);
  assert.deepEqual([got.get('a').other, got.get('a').idle, got.get('c').other, got.get('c').idle], [5, 55, 0, 55]);
});
test('the chart: pixels get what took most of them, and a pause stays empty', () => {
  const m = (...ps) => activityMarks(ps.map((x) => p(...x)), (t) => t).map((x) => [x.k, x.a, x.b]);
  assert.deepEqual(m(['model', 0, 10], ['test', 10, 20]), [['model', 0, 10], ['test', 10, 20]]);
  assert.deepEqual(m(['model', 0, 1.5], ['tool', 1.5, 2], ['model', 2, 3.5], ['tool', 3.5, 4]), [['model', 0, 4]]);
  assert.deepEqual(m(['model', 0, 4], ['tool', 8, 8.5], ['model', 12, 14]), [['model', 0, 4], ['model', 12, 14]]);
});
test('the chart: a pie has a slice and a line of the legend for what is there only', () => {
  const x = (l, ms) => ({ l, ms, color: l, what: '' });
  const two = activityPie([x('Model', 75), x('Tests', 0), x('Reviews', 25)], 'all', 102);
  assert.deepEqual([...two.matchAll(/<path d="([^"]+)" fill="(\w+)"/g)].map((m) => [m[2], m[1]]), [['Model', 'M51 51L51.00 1.00A50 50 0 1 1 1.00 51.00Z'], ['Reviews', 'M51 51L1.00 51.00A50 50 0 0 1 51.00 1.00Z']]);
  assert.deepEqual([...two.matchAll(/<span>([^<]+)<\/span>/g)].map((m) => m[1]), ['Model', '75 ms', '75 %', 'Reviews', '25 ms', '25 %']);
  assert.match(activityPie([x('Model', 5)], 'one'), /<circle [^>]*fill="Model"/); // an arc can't be a whole circle
  assert.equal(activityPie([x('Model', 0)], 'none'), '');
});
