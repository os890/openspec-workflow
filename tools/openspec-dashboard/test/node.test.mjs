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
  for (const a of apps) if (a.p.exitCode == null) { a.p.kill('SIGTERM'); await a.ended; }
  fs.rmSync(base, { recursive: true, force: true });
});
const port = await new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port: p } = s.address(); s.close(() => r(p)); }); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function start() {
  const p = spawn('/usr/bin/perl', [app, '--port', String(port)], { env: { ...process.env, HOME: home, OSN_QUIET: '1' }, stdio: ['pipe', 'pipe', 'pipe'] });
  const a = { p, out: '', at: 0, ended: new Promise((r) => p.on('close', r)) };
  for (const s of [p.stdout, p.stderr]) { s.setEncoding('utf8'); s.on('data', (d) => { a.out += d; }); }
  a.sees = async (what) => { // the next time that the app says it
    for (let i = 0; i < 150; i++) { const m = a.out.slice(a.at).match(what); if (m) { a.at += m.index + m[0].length; return m; } await wait(100); }
    assert.fail(`the app did not say ${what}:\n${a.out}`);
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
    await a.sees(/\[y\/N\]/);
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
    await a.sees(/Nothing good[\s\S]*touch[\s\S]*\[y\/N\]/);
    a.types('');
    await assert.rejects(no, /refused there/);
    assert.ok(!fs.existsSync(mark));

    // one yes for a topic with a file: the app shows the commands and what they say, and the exit code comes back
    const file = path.join(base, 'tool.sh');
    fs.writeFileSync(file, 'echo "from the file"; echo wrong >&2; printf "\\033[31mred\\n"; exit 7\n');
    let out = '';
    const yes = offload.topic('mini', { title: 'Two \u001b[2Jtools', script: 'bash ./tool.sh', files: [file], onData: (d) => { out += d; } });
    yes.catch(() => {});
    await a.sees(/set something up on this Mac: Two ·\[2Jtools[\s\S]*tool\.sh \(\d+ bytes\)[\s\S]*\[y\/N\]/);
    a.types('y');
    assert.equal(await yes, 7);
    assert.match(out, /from the file\nwrong\n/);
    await a.sees(/sent tool\.sh[\s\S]*\$ bash \.\/tool\.sh[\s\S]*\| from the file[\s\S]*\| ·\[31mred[\s\S]*exit code 7[\s\S]*done/);

    // a service that goes on holds nothing up; without an open topic nothing runs
    const id = offload.topicOpen('mini', 'In steps', 'A service');
    await a.sees(/In steps[\s\S]*\[y\/N\]/);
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

  test('the folder for the other Mac holds the app and nothing of this one', () => {
    const { dir } = offload.nodeApp(base);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['README.md', 'openspec-node.pl']);
    assert.ok(!fs.readFileSync(path.join(dir, 'README.md'), 'utf8').includes(os.userInfo().username));
  });
});
