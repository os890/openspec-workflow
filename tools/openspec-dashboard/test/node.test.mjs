// node --test test/  (openspec-node.pl, the app of an optional build Mac: the real app, ssh and sshd on this computer, in a temp home)
import { test, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'osd-node-')));
const home = path.join(base, 'home'), app = new URL('../openspec-node.pl', import.meta.url).pathname;
fs.mkdirSync(home);
process.env.XDG_STATE_HOME = path.join(base, 'state');
const offload = await import('../offload.mjs');
const apps = [];
after(async () => {
  for (const a of apps) await a.stop();
  fs.rmSync(base, { recursive: true, force: true });
});
const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => r(p)); }); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function start(terminal = false) { // in a terminal: 80 x 24, as its size is not known
  const cmd = ['/usr/bin/perl', app, '--port', String(port)];
  const [exe, ...args] = terminal ? ['/bin/sh', '-c', 'cat | /usr/bin/script -q /dev/null "$@"', 'sh', ...cmd] : cmd; // script wants a pipe, node gives a socket
  const p = spawn(exe, args, { env: { ...process.env, HOME: home, OSN_QUIET: '1', TERM: 'xterm-256color' }, stdio: ['pipe', 'pipe', 'pipe'] });
  const a = { p, out: '', at: 0, ended: new Promise((r) => p.on('close', r)) };
  for (const s of [p.stdout, p.stderr]) { s.setEncoding('utf8'); s.on('data', (d) => { a.out += d; }); }
  a.sees = async (what) => { // the next time that the app says it
    for (let i = 0; i < 150; i++) { const m = a.out.slice(a.at).match(what); if (m) { a.at += m.index + m[0].length; return m; } await wait(100); }
    assert.fail(`the app did not say ${what}:\n${a.out}`);
  };
  a.stop = async () => {
    if (p.exitCode != null) return;
    if (terminal) { process.kill(Number(fs.readFileSync(path.join(home, '.openspec-offload', 'node', 'pid'), 'utf8')), 'SIGTERM'); p.stdin.end(); } else p.kill('SIGTERM');
    await a.ended;
  };
  a.types = (s) => p.stdin.write(`${s}\n`);
  apps.push(a);
  await a.sees(/waiting for connections/);
  return a;
}
const raw = (text) => new Promise((resolve) => { let got = ''; const s = net.connect(port, '127.0.0.1', () => s.write(text)); s.on('data', (d) => { got += d; }); s.on('error', () => {}); s.on('close', () => resolve(got)); });

describe('the node app', { skip: process.platform !== 'darwin' }, () => {
  test('pairing, topics and builds, each after the yes it needs', async () => {
    let a = await start();

    // before the pairing: SSH gets nowhere, anything else no answer
    assert.equal(await raw('GET / HTTP/1.0\r\n\r\n'), '');
    await a.sees(/neither a pairing request nor SSH/);
    assert.equal(await raw('SSH-2.0-x\r\n'), '');
    await a.sees(/no Mac is paired yet/);
    assert.match(await raw('OPENSPEC-PAIR 1 AAAA BBBB\n'), /^NO /);
    await a.sees(/not understood/);

    // withdrawn, and asked again at once
    (await offload.askPairing('127.0.0.1', port)).cancel();

    // accepted; the code is the same on both sides
    const p = await offload.askPairing('127.0.0.1', port);
    assert.match(p.code, /^([A-Z2-9]{4}-){4}[A-Z2-9]{4}$/);
    await a.sees(/withdrawn or not answered/);
    assert.equal((await a.sees(/same code:\s+(\S+)/))[1], p.code);
    assert.match(await raw(`OPENSPEC-PAIR 1 ${offload.ensureKey().split(' ')[1]} eA==\n`), /^NO Another/);
    await a.sees(/\[y\/\S*N\]/);
    a.types('y');
    assert.deepEqual(await p.done, { ok: true });
    await a.sees(/paired with/);
    const { host, ping } = await offload.addPaired(p, 'mini');
    assert.equal(host.port, port);
    assert.equal(ping.ok, false);
    assert.match(ping.err, /not set up yet/);

    // a topic that is refused runs nothing
    const mark = path.join(base, 'ran');
    const no = offload.topic('mini', { title: 'Nothing good', script: `touch '${mark}'` });
    no.catch(() => {});
    await a.sees(/Nothing good[\s\S]*touch[\s\S]*\[y\/\S*N\]/);
    a.types('');
    await assert.rejects(no, /refused there/);
    assert.ok(!fs.existsSync(mark));

    // one yes for a topic with a file: the app shows the commands and what they say, and the exit code comes back
    const file = path.join(base, 'tool.sh');
    fs.writeFileSync(file, 'echo "from the file"; echo wrong >&2; printf "\\033[31mred\\n"; exit 7\n');
    let out = '';
    const yes = offload.topic('mini', { title: 'Two \u001b[2Jtools', script: 'bash ./tool.sh', files: [file], onData: (d) => { out += d; } });
    yes.catch(() => {});
    await a.sees(/set something up on this Mac: Two ·\[2Jtools[\s\S]*tool\.sh \(\d+ bytes\)[\s\S]*\[y\/\S*N\]/);
    a.types('y');
    assert.equal(await yes, 7);
    assert.match(out, /from the file\nwrong\n/);
    await a.sees(/sent tool\.sh[\s\S]*\$ bash \.\/tool\.sh[\s\S]*\| from the file[\s\S]*\| ·\[31mred[\s\S]*exit code 7[\s\S]*done/);

    // a service that goes on holds nothing up; without an open topic nothing runs
    const id = offload.topicOpen('mini', 'In steps', 'A service');
    await a.sees(/In steps[\s\S]*\[y\/\S*N\]/);
    a.types('y');
    const t = await id, t0 = Date.now();
    assert.equal(await offload.topicRun('mini', t, 'sleep 20 & echo $! > pid; echo up'), 0);
    assert.ok(Date.now() - t0 < 10000);
    process.kill(Number(fs.readFileSync(path.join(home, '.openspec-offload', 'node', 'files', t, 'pid'), 'utf8')));
    // sudo's question is answered at the app, not here
    const asks = offload.topicRun('mini', t, '"$SUDO_ASKPASS" Password: > got');
    await a.sees(/administrator rights[\s\S]*Password: /);
    a.types('s3cret word');
    assert.equal(await asks, 0);
    assert.equal(fs.readFileSync(path.join(home, '.openspec-offload', 'node', 'files', t, 'got'), 'utf8'), 's3cret word\n');
    // e ends it, with the command that runs
    const long = offload.topicRun('mini', t, 'echo started; sleep 60');
    long.catch(() => {});
    await a.sees(/\| started/);
    a.types('e');
    await assert.rejects(long, /ended here/);
    await assert.rejects(offload.topicRun('mini', t, 'echo no'), /not open/);
    assert.ok(!a.out.includes('s3cret'));

    // two at a time, each with its own yes; the end of one leaves the other alone
    const one = offload.topicOpen('mini', 'One', 'Sets up One');
    await a.sees(/Sets up One[\s\S]*\[y\/\S*N\]/);
    a.types('y0'); // asked again, neither a yes nor a no
    await a.sees(/y and the hours[\s\S]*\[y\/\S*N\]/);
    a.types('y100'); // may be a typo: asked once more, and a no there is no refusal
    await a.sees(/Really for 100 hours \(4 days and 4 hours\)\? \[y\/N\]/);
    a.types('');
    await a.sees(/Not allowed yet[\s\S]*\[y\/\S*N\]/);
    a.types('y10');
    await a.sees(/"One": allowed for 10 hours/);
    const t1 = await one, until = (id) => Number(fs.readFileSync(path.join(home, '.openspec-offload', 'node', 'topic', id), 'utf8').split('\n')[2]) - Date.now() / 1000;
    assert.ok(Math.abs(until(t1) - 36000) < 60);
    const r1 = offload.topicRun('mini', t1, 'echo one runs; while [ ! -e stop ]; do sleep 0.1; done; echo one ends; exit 4');
    await a.sees(/\| one runs/);
    const two = offload.topicOpen('mini', 'Two', 'Sets up Two');
    await a.sees(/Sets up Two[\s\S]*Open at the same time: #\d+ One\nAllow #\d+\?\n\[y\/\S*N\]/);
    a.types('y');
    const t2 = await two;
    assert.ok(Math.abs(until(t2) - 7200) < 60);
    assert.equal(await offload.topicRun('mini', t2, 'echo two runs'), 0);
    await a.sees(/#\d+   \| two runs/);
    a.types('e');
    const [, n2] = await a.sees(/Several are open: #\d+ One, #(\d+) Two/);
    a.types(`e ${n2}`);
    await a.sees(/"Two": ended here/);
    await assert.rejects(offload.topicRun('mini', t2, 'echo no'), /not open/);
    fs.writeFileSync(path.join(home, '.openspec-offload', 'node', 'files', t1, 'stop'), '');
    assert.equal(await r1, 4);
    await offload.topicClose('mini', t1);

    // the offload commands, once they are there; nothing else
    const bin = path.join(home, '.openspec-offload', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.copyFileSync(new URL('../offload-remote.sh', import.meta.url).pathname, path.join(bin, 'offload-remote.sh'));
    assert.equal((await offload.ping(host)).ok, true);
    assert.deepEqual(await offload.lacksNow(host, await offload.ping(host), ['git', 'osd-no-such-tool']), ['osd-no-such-tool']);
    const project = path.join(base, 'p');
    execFileSync('git', ['init', '-q', project]);
    fs.writeFileSync(path.join(project, 'a.txt'), 'a');
    const c = offload.config(); c.on = true; fs.writeFileSync(path.join(offload.DIR, 'config.json'), JSON.stringify(c));
    let built = '';
    const r = await offload.runCommand({ root: project, command: 'cat a.txt; echo built; exit 5', onData: (d) => { built += d; } });
    assert.equal(r.code, 5, JSON.stringify(r));
    assert.match(built, /abuilt/);
    await a.sees(/build in p-[^\n]*built[\s\S]*exit code 5/);

    // stopped: not reachable, so builds run here; started again: still paired, and the topics are over
    a.p.kill('SIGTERM'); await a.ended;
    const off = await offload.ping(host);
    assert.equal(off.ok, false);
    assert.equal(off.unreachable, true);
    a = await start();
    assert.equal((await offload.ping(host)).ok, true);
    await assert.rejects(offload.topicRun('mini', t, 'echo no'), /not open/);

    // another key gets nowhere; forgotten: this one neither
    const key = path.join(base, 'other');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
    assert.throws(() => execFileSync('ssh', ['-F', '/dev/null', '-T', '-i', key, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', `UserKnownHostsFile=${base}/kh`, '-p', String(port), '127.0.0.1', 'ping'], { stdio: 'pipe' }));
    await a.sees(/SSH without the key of a paired Mac/);
    const cli = (...w) => execFileSync('/usr/bin/perl', [app, ...w], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    cli('forget', cli('paired').split(' ')[0]);
    assert.equal(cli('paired'), '');
    assert.equal((await offload.ping(host)).ok, false);
  });

  test('more than one request: a full screen with a list, a question for each and their logs', async () => {
    for (const x of apps) await x.stop();
    const a = await start(true);
    const p = await offload.askPairing('127.0.0.1', port);
    await a.sees(/\[y\/N\]/);
    a.types('y');
    assert.deepEqual(await p.done, { ok: true });
    await offload.addPaired(p, 'screen');
    const key = async (k) => { await wait(1300); a.p.stdin.write(k); }; // keys count once the question was there for a moment

    const long = Array.from({ length: 40 }, (_, i) => `line ${i + 1} of it`).join('\n');
    const one = offload.topicOpen('screen', 'First', 'Sets up First'), two = a.sees(/\[y\/\S*N\]/).then(() => offload.topicOpen('screen', 'Second', long));
    await a.sees(/0 open, 2 waiting for you/);
    await a.sees(/Sets up First/);
    a.p.stdin.write('y'); // typed for something else when it opened
    await key('y'); await a.sees(/Yes, for 2 hours/);
    a.p.stdin.write('1'); await a.sees(/Yes, for 1 hour /); a.p.stdin.write('0'); await a.sees(/Yes, for 10 hours/);
    a.p.stdin.write('\n');
    const t1 = await one;
    const r1 = offload.topicRun('screen', t1, 'echo first runs; "$SUDO_ASKPASS" x > got; cat got | wc -c');
    await a.sees(/Enter: type the password/);
    await key('\n'); await a.sees(/Esc stops typing/);
    a.p.stdin.write('pass e y n l'); await wait(300); a.p.stdin.write('\n');
    assert.equal(await r1, 0);
    assert.equal(fs.readFileSync(path.join(home, '.openspec-offload', 'node', 'files', t1, 'got'), 'utf8'), 'pass e y n l\n');

    // a question that does not fit: no yes before its end was shown
    await key('\t'); await a.sees(/more lines: PgDn reads on/);
    let said = false; two.then(() => { said = true; }, () => {});
    a.p.stdin.write('y'); await wait(1200);
    assert.equal(said, false);
    for (let i = 0; i < 8; i++) { a.p.stdin.write('\u001b[6~'); await wait(100); }
    await a.sees(/y: yes \(then the hours\)   n: no/);
    a.p.stdin.write('y'); await a.sees(/Yes, for 2 hours/);
    a.p.stdin.write('25\n'); await a.sees(/Really for 25 hours \(1 day and 1 hour\)/);
    a.p.stdin.write('\n'); await wait(600);
    assert.equal(said, false);
    a.p.stdin.write('y');
    const t2 = await two;

    // both run; e twice ends the chosen one only
    await a.sees(/open until/);
    const r2 = offload.topicRun('screen', t2, 'echo second runs; sleep 60');
    r2.catch(() => {});
    await a.sees(/second runs/);
    await key('e'); await a.sees(/Press e again to end #2/);
    a.p.stdin.write('e');
    await assert.rejects(r2, /ended here/);
    assert.equal(await offload.topicRun('screen', t1, 'echo still here'), 0);

    // back to the plain log, which has everything; the terminal is as before
    await key('l');
    await a.sees(/\u001b\[\?1049l[\s\S]*allowed for 10 hours[\s\S]*#1   \| first runs[\s\S]*allowed for 25 hours[\s\S]*#2   \| second runs[\s\S]*#1   \| still here/);
    await offload.topicClose('screen', t1);
    assert.ok(!a.out.includes('pass e'));
  });

  test('the folder for the other Mac holds the app and nothing of this one', () => {
    const { dir } = offload.nodeApp(base);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['README.md', 'openspec-node.pl']);
    assert.ok(!fs.readFileSync(path.join(dir, 'README.md'), 'utf8').includes(os.userInfo().username));
  });
});
