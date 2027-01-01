// node --test test/  (when tests ran, and whether the work waited for them: the session records, and the chart's part)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { testIn, logsOf, testMs, testMarks as marksIn, gateTests, newFile, feed, sessionTests, collect, reviewOf } from '../testruns.mjs';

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
const parts = (...fs_) => sessionTests(fs_).parts.map((p) => [(p.t0 - T(0)) / 1000, (p.t1 - T(0)) / 1000, p.beside]);

test('in front, the work waits; in the background, it goes on until the session has nothing else to do', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-tb-')), out = path.join(base, 'b12.output'); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.writeFileSync(out, ran(1000));
  assert.deepEqual(parts(file(says(0, bash('a', 'cargo test')), gets(100, 'a'), says(110, { type: 'text', text: 'green' }))), [[0, 100, false]]);
  const bg = [says(0, bash('a', 'cargo test')), gets(1, 'a', 'Command running in background with ID: b12.'), says(20, { type: 'tool_use', id: 'e', name: 'Edit', input: {} }), gets(21, 'e'), says(60, { type: 'text', text: 'I wait' })];
  const end = JSON.stringify({ type: 'user', timestamp: at(200), message: { content: `<task-notification><task-id>b12</task-id><output-file>${out}</output-file></task-notification>` } });
  assert.deepEqual(parts(file(...bg, end)), [[0, 1, false], [1, 60, true], [60, 200, false]]);
  assert.deepEqual(parts(file(...bg)), []); // no end known yet
});
test('sub-agents that work meanwhile count as work; waiting for one, or asking the user, does not', () => {
  const main = file(says(0, bash('a', 'cargo test')), gets(100, 'a'));
  assert.deepEqual(parts(main, file(says(10, { type: 'tool_use', id: 'r', name: 'Read', input: {} }), gets(12, 'r'), says(50, { type: 'text', text: 'x' }))), [[0, 10, false], [10, 50, true], [50, 100, false]]);
  // the agent runs the tests, the main session waits for the agent; another one waits for the user
  const agent = file(says(10, bash('b', './mvnw test')), gets(90, 'b')), waits = file(says(0, { type: 'tool_use', id: 'g', name: 'Agent', input: {} }, { type: 'tool_use', id: 'q', name: 'AskUserQuestion', input: {} }), gets(95, 'g'), gets(96, 'q'));
  assert.deepEqual(parts(agent, waits), [[10, 90, false]]);
});
test('only the tests themselves count, as their runner says; without that the time is unknown', (t) => {
  for (const [out, want] of [[`   Finished \`test\` profile in 1m 20s\n${ran(12)}\n${ran(3)}`, 15000], [`${ran(12)}\n--\n${ran(12)}`, 12000], ['   Duration  9.50s (transform 2.10s, setup 1s, import 4s, tests 3.20s, environment 5s)', 3200],
    ['   Duration  4.00s (transform 2s, tests 9.00s)', 4000], ['  39 passed (2.1m)', 126000], ['[INFO] Tests run: 4, Failures: 0, Time elapsed: 2.5 s -- in A\n[INFO] Tests run: 1, Failures: 0, Time elapsed: 2.5 s -- in B\n[INFO] Tests run: 5, Failures: 0', 5000],
    ['  duration_ms 70.1\nℹ duration_ms 8200.4', 8200], ['===== 3 passed, 1 failed in 4.20s =====', 4200], ['\x1b[2m   Duration \x1b[22m 2.00s', 2000], ['Finished in 80s', null], ['', null]]) assert.equal(testMs(out), want, out);
  // it builds for 70 s, then tests for 30 s
  assert.deepEqual(parts(file(says(0, bash('a', 'cargo test')), gets(100, 'a', ran(30)))), [[70, 100, false]]);
  const none = sessionTests([file(says(0, bash('a', 'cargo test')), gets(100, 'a', 'exit 0'))]);
  assert.deepEqual([none.parts, none.runs.map((r) => r.timed)], [[], [false]]);
  // in the background: from the output file; a gate: from its log
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-tm-')), out = path.join(base, 'b12.output'); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.writeFileSync(out, ran(40));
  const end = JSON.stringify({ type: 'user', timestamp: at(200), message: { content: `<task-notification><task-id>b12</task-id><output-file>${out}</output-file></task-notification>` } });
  assert.deepEqual(parts(file(says(0, bash('a', 'cargo test')), gets(1, 'a', 'Command running in background with ID: b12.'), end)), [[160, 200, false]]);
  assert.deepEqual(gateTests([{ id: 1, log: out, t0: T(0), t1: T(300) }, { id: 2, log: out, t0: T(0), t1: null }, { id: 3, log: `${out}x`, t0: 1, t1: 2 }]), { 1: [[T(260), T(300)]] });
});
test('output that goes to files is read there: each run counts until its file was last changed', (t) => {
  assert.deepEqual(logsOf('cd /w/app\nD=/tmp/x\ncargo test > $D/a.txt 2>&1; (./test.sh | tee -a "${D}/b.txt") 2>/dev/null; x >>c.txt; y > $UNKNOWN/d; z >&2'), ['/tmp/x/a.txt', '/tmp/x/b.txt', '/w/app/c.txt']);
  assert.deepEqual([logsOf('a > b', '/w'), logsOf('a > b'), logsOf('cat <<EOF\nx > /tmp/y\nEOF')], [['/w/b'], [], []]);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-tl-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const log = (name, s, text) => { fs.writeFileSync(path.join(base, name), text); fs.utimesSync(path.join(base, name), T(s) / 1000, T(s) / 1000); };
  const cmd = `D=${base}; cargo test > $D/a 2>&1; ./test.sh > $D/b 2>&1; pnpm run lint > $D/c; grep "test result" $D/b`;
  const of = (out, command = cmd) => { const s = sessionTests([file(says(0, bash('a', command)), gets(1000, 'a', out))]); return [s.parts.map((p) => [(p.t0 - T(0)) / 1000, (p.t1 - T(0)) / 1000]), s.runs.filter((r) => r.timed === false).length]; };
  log('a', 300, ran(100)); log('b', 900, ran(400)); log('c', 950, 'All files pass linting.');
  assert.deepEqual(of(ran(400)), [[[200, 300], [500, 900]], 0]); // what is shown again counts once
  assert.deepEqual(of(ran(20)), [[[200, 300], [500, 900], [980, 1000]], 0]);
  log('a', 5000, ran(100)); log('b', 5000, ran(400)); // written again since then: only what the output says
  assert.deepEqual(of(ran(20)), [[[980, 1000]], 0]);
  log('a', 300, `## tests start ${at(100)}\n## tests end ${at(290)} (started ${at(100)})`);
  assert.deepEqual(of('exit 0', `./check-all.sh > ${base}/a`), [[[100, 290]], 0]);
});
test('a test script prints when its tests start and end: exactly that time counts, whatever the script is called', () => {
  const z = (s) => at(s).replace('.000Z', 'Z'), start = (s) => `## tests start ${z(s)}`, end = (s, from) => `## tests end ${z(s)}${from == null ? '' : ` (started ${z(from)})`}`;
  const of = (out, command = './check-all.sh') => parts(file(says(0, bash('a', command)), gets(100, 'a', out))).map(([a, b]) => [a, b]);
  assert.deepEqual(of(`building\n${start(40)}\n${ran(3)}\n${end(70, 40)}`), [[40, 70]]);
  assert.deepEqual(of(`${start(40)}\n${end(70)}`), [[40, 70]]);
  assert.deepEqual(of(end(70, 40)), [[40, 70]]); // a cut output
  assert.deepEqual(of(start(40)), [[40, 100]]); // broke off
  assert.deepEqual(of([start(10), start(20), end(50, 10), end(60, 20), start(80), end(90, 80)].join('\n')), [[10, 60], [80, 90]]); // in parallel
  assert.deepEqual(of(`${end(-500, -600)}\n${end(70, 40)}`, 'cat old.log; cargo test'), [[40, 70]]); // an older log
  assert.deepEqual(of('echo "## tests start $(date -u +%FT%TZ)"', 'cat test.sh'), []);
  assert.deepEqual(marksIn('## tests end 2026-12-31T02:30:10+0100 (started 2026-12-31T02:30:00+0100)', Date.UTC(2026, 11, 31, 1, 30), Date.UTC(2026, 11, 31, 1, 31)).map(([a, b]) => b - a), [10000]);
});
test('short ones and one whose session was closed are left out, two at once count once', () => {
  assert.deepEqual(parts(file(says(0, bash('a', 'cargo test')), gets(3, 'a'), says(10, bash('b', 'cargo test')), gets(10 + 5 * 3600, 'b'))), []);
  assert.deepEqual(parts(file(says(0, bash('a', 'cargo test'), bash('b', 'pnpm test')), gets(50, 'a'), gets(80, 'b'))), [[0, 80, false]]);
});
test('only what is new is read, and what was found stays when a record is deleted', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-tr-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const sid = '11111111-2222-4333-8444-555555555555', rec = path.join(base, 'p', `${sid}.jsonl`), cache = path.join(base, 'state', 'x.json');
  const get = () => collect([{ dir: path.join(base, 'p'), wt: '' }, { dir: path.join(base, 'w'), wt: 'm2-1' }], cache);
  fs.mkdirSync(path.join(base, 'p', sid, 'subagents'), { recursive: true }); fs.mkdirSync(path.join(base, 'w'));
  assert.deepEqual(get(), { parts: [], runs: [], reviews: [], reviewers: [] });
  const [a, b] = [says(0, bash('a', 'cargo test')), gets(100, 'a', `grün ${ran(1000)}`)];
  fs.writeFileSync(rec, `${a}\n${b.slice(0, 60)}`); assert.equal(get().runs.length, 0); // a line that is not finished
  fs.appendFileSync(rec, `${b.slice(60)}\n`); assert.equal(get().runs.length, 1);
  fs.writeFileSync(path.join(base, 'p', sid, 'subagents', 'agent-1.jsonl'), `${says(20, { type: 'tool_use', id: 'r', name: 'Read', input: {} })}\n${gets(70, 'r')}\n`);
  assert.deepEqual(get().parts.map((p) => p.beside), [false, true, false]);
  fs.writeFileSync(path.join(base, 'w', `${sid}.jsonl`), `${a}\n${b}\n`); assert.deepEqual(get().runs.map((r) => r.wt), [undefined, 'm2-1']);
  fs.rmSync(path.join(base, 'p'), { recursive: true }); assert.equal(get().runs.length, 2);
  // kept by an older version: what can't be read anew stays, and so does a time that is unknown by now
  const kept = JSON.parse(fs.readFileSync(cache, 'utf8')); kept.version = 0; kept.files[path.join(base, 'w', `${sid}.jsonl`)].runs.push({ id: 'a>0', t0: T(10), t1: T(20), cmd: 'x' }); fs.writeFileSync(cache, JSON.stringify(kept));
  fs.writeFileSync(path.join(base, 'w', `${sid}.jsonl`), `${a}\n${gets(100, 'a', 'exit 0')}\n`);
  assert.deepEqual(get().runs.map((r) => [r.wt, r.timed]), [[undefined, undefined], ['m2-1', undefined], ['m2-1', undefined]]);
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
test('review agents: at the same time they count once, per change, beside the work or not, without their pauses', (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-rv-')); t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const sid = '11111111-2222-4333-8444-555555555555', sub = path.join(base, 'p', sid, 'subagents'); fs.mkdirSync(sub, { recursive: true });
  const read = { type: 'tool_use', id: 'r', name: 'Read', input: {} };
  const agent = (id, description, prompt, ...secs) => {
    fs.writeFileSync(path.join(sub, `agent-${id}.meta.json`), JSON.stringify({ description }));
    fs.writeFileSync(path.join(sub, `agent-${id}.jsonl`), `${[JSON.stringify({ type: 'user', timestamp: at(secs[0]), message: { content: prompt } }), ...secs.slice(1).map((s) => says(s, { type: 'text', text: 'x' }))].join('\n')}\n`);
  };
  agent(1, 'Diff review', 'Review the diff of OpenSpec change `a`', 0, 60, 100);
  agent(2, 'Long-term check', 'Check whether OpenSpec change `a` takes', 50, 150, 5000, 5040); // asked again later
  agent(3, 'Acceptance check', 'You check whether OpenSpec change `b` is done', 200, 300);
  agent(4, 'Docs', 'OpenSpec change `a` is implemented', 120, 140);
  fs.writeFileSync(path.join(base, 'p', `${sid}.jsonl`), `${says(20, read)}\n${gets(40, 'r')}\n`);
  const got = collect([{ dir: path.join(base, 'p'), wt: '' }], path.join(base, 'x.json')), s = (x) => (x - T(0)) / 1000;
  assert.deepEqual(got.reviews.map((p) => [s(p.t0), s(p.t1), p.beside, p.change]), [[0, 20, false, 'a'], [20, 40, true, 'a'], [40, 120, false, 'a'], [120, 140, true, 'a'], [140, 150, false, 'a'], [200, 300, false, 'b'], [5000, 5040, false, 'a']]);
  assert.deepEqual(got.reviewers.map((r) => r.cmd), ['Diff review', 'Long-term check', 'Acceptance check', 'Long-term check']);
});

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const { testsByChange, testMarks } = new Function(`${html.slice(html.indexOf('function testsByChange('), html.indexOf('// ---- cycle time per change'))}; return { testsByChange, testMarks };`)();
test('the chart: test time belongs to the change worked on then, in a worktree to one of its milestone', () => {
  const changes = [{ name: 'a', milestone: 'M1' }, { name: 'b', milestone: 'M1' }, { name: 'c', milestone: 'M2.1' }];
  const times = new Map([['a', { specified: 0, 'in-progress': 10, archived: 50 }], ['b', { specified: 5, 'in-progress': 60 }], ['c', { specified: 0, 'in-progress': 5 }]]);
  const p = (t0, t1, x = {}) => ({ t0, t1, beside: false, ...x });
  const got = testsByChange({ parts: [p(20, 30, { wt: 'm1' }), p(30, 34, { wt: 'm1', beside: true }), p(52, 54, { wt: 'm1' }), p(20, 30, { wt: 'm2-1' }), p(70, 80)], runs: [{ t0: 20, t1: 34, wt: 'm1', cmd: 'cargo test' }] }, changes, times);
  assert.deepEqual(['a', 'b', 'c'].map((n) => [got.get(n)?.wait, got.get(n)?.side, got.get(n)?.runs.length]), [[10, 4, 1], [12, 0, 0], [10, 0, 0]]);
  // one that names its change belongs to it, whenever it ran; an unknown name does not count
  const named = testsByChange({ parts: [p(20, 30, { wt: 'm1', change: 'b' }), p(20, 30, { wt: 'm1', change: 'gone' })] }, changes, times);
  assert.deepEqual([...named].map(([n, o]) => [n, o.wait]), [['b', 10], ['a', 10]]);
  assert.equal(testsByChange(null, changes, times).size, 0);
});
test('the chart: pieces too close to point at share a tooltip', () => {
  const marks = (px, ...ps) => testMarks(ps.map(([t0, t1, beside]) => ({ t0, t1, beside })), (t) => t / px).map((m) => m.parts.length);
  assert.deepEqual(marks(100, [0, 50, false], [50, 60, true]), [2]);
  assert.deepEqual(marks(1, [0, 50, false], [50, 60, true]), [1, 1]);
});
