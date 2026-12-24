// node --test test/  (the macOS app of launcher.mjs: built into a temporary home, nothing is installed)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const has = (cmd, ...a) => { try { execFileSync(cmd, a, { stdio: 'ignore' }); return true; } catch { return false; } };
const skip = process.platform !== 'darwin' || !has('xcode-select', '-p') ? 'needs macOS with the Command Line Tools' : false;
const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'osd-app-')));
after(() => fs.rmSync(home, { recursive: true, force: true }));
const env = { ...process.env, HOME: home, XDG_STATE_HOME: path.join(home, 'state') };
const install = (...a) => execFileSync(process.execPath, [new URL('../launcher.mjs', import.meta.url).pathname, ...a], { env, encoding: 'utf8' });
const app = path.join(home, 'Applications', 'Test Dash.app'), exe = path.join(app, 'Contents', 'MacOS', 'Test Dash');
const sign = () => spawnErr('codesign', '-dvvv', app);
const spawnErr = (cmd, ...a) => execFileSync('sh', ['-c', '"$@" 2>&1', 'sh', cmd, ...a], { encoding: 'utf8' });

test('the app has a name, an icon and an identity that stays when only the options change', { skip }, () => {
  install('install', '--name=Test Dash', '--port=4999', '--tab', '--', '--project=/a');
  const first = sign();
  assert.match(first, /^Identifier=local\.openspec-dashboard\.test-dash$/m);
  assert.ok(fs.statSync(path.join(app, 'Contents', 'Resources', 'AppIcon.icns')).size > 1000);
  assert.match(install('install', '--name=Test Dash', '--port=4998', '--tab', '--', '--project=/b'), /up to date/);
  assert.equal(sign().match(/^CDHash=.*/m)[0], first.match(/^CDHash=.*/m)[0]);
  assert.match(fs.readFileSync(path.join(home, 'state', 'openspec-dashboard', 'test-dash-start.sh'), 'utf8'), /localhost:4998[^]*--project=\/b/);
});
test('--serve runs the server as its child, hands signals on and ends with its exit code', { skip, timeout: 20000 }, async (t) => {
  const code = "process.on('SIGTERM', () => process.exit(7)); console.log(process.ppid, process.argv[1]); setInterval(() => {}, 1000);";
  const p = spawn(exe, ['--serve', process.execPath, '-e', code, 'a b'], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => p.kill('SIGKILL'));
  const line = await new Promise((r) => p.stdout.once('data', (d) => r(String(d).trim())));
  assert.equal(line, `${p.pid} a b`);
  p.kill('SIGTERM');
  assert.equal(await new Promise((r) => p.once('exit', r)), 7);
});
test('opened without arguments it runs the start script', { skip }, () => {
  fs.writeFileSync(path.join(home, 'state', 'openspec-dashboard', 'test-dash-start.sh'), 'echo started; exit 3');
  assert.throws(() => execFileSync(exe, { encoding: 'utf8', timeout: 20000 }), (e) => e.status === 3 && e.stdout === 'started\n');
});
test('uninstall removes the app and what belongs to it', { skip }, () => {
  install('uninstall', '--name=Test Dash');
  assert.deepEqual([fs.existsSync(app), fs.readdirSync(path.join(home, 'state', 'openspec-dashboard'))], [false, []]);
});
