// node --test test/  (files of the user that the hooks and the setup bundle write next to)
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'osd-set-')));
after(() => fs.rmSync(base, { recursive: true, force: true }));
const user = path.join(base, 'settings.json');
process.env.XDG_STATE_HOME = path.join(base, 'state');
process.env.OSD_OFFLOAD_CLAUDE_SETTINGS = user;
const { installHook } = await import('../agent-hook.mjs');
const offload = await import('../offload.mjs');
const other = { type: 'command', command: 'my-own-check' };
const project = path.join(base, 'p'), local = path.join(project, '.claude', 'settings.local.json');
fs.mkdirSync(path.dirname(local), { recursive: true });
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

test('settings that are no valid JSON are left as they are', () => {
  const text = '{\n  "permissions": { "allow": ["Bash(ls)"] },\n}\n';
  for (const [f, write] of [[local, () => installHook(project)], [local, () => installHook(project, true)], [user, () => offload.setOn(true)], [user, () => offload.setOn(false)]]) {
    fs.writeFileSync(f, text);
    assert.throws(write, /not valid JSON.*Nothing was changed/);
    assert.equal(fs.readFileSync(f, 'utf8'), text);
  }
  assert.equal(offload.config().on, false);
});

test('our hook comes and goes, the others stay, also in the same entry', () => {
  for (const [f, ev, on, off] of [[local, 'PreToolUse', () => installHook(project), () => installHook(project, true)], [user, 'PreToolUse', () => offload.setOn(true), () => offload.setOn(false)]]) {
    fs.writeFileSync(f, JSON.stringify({ model: 'x', hooks: { [ev]: [{ matcher: 'Bash', hooks: [other] }] } }));
    on(); on();
    const s = read(f);
    assert.equal(s.hooks[ev].length, 2);
    s.hooks[ev] = [{ matcher: 'Bash', hooks: [other, s.hooks[ev][1].hooks[0]] }]; // merged by hand
    fs.writeFileSync(f, JSON.stringify(s));
    off();
    assert.deepEqual(read(f), { model: 'x', hooks: { [ev]: [{ matcher: 'Bash', hooks: [other] }] } });
  }
  fs.rmSync(local); installHook(project);
  assert.ok(read(local).hooks.Stop);
});

test('the setup bundle goes into a folder of its own; what is in the given one stays', { skip: process.platform !== 'darwin' }, () => {
  const into = path.join(base, 'usb');
  fs.mkdirSync(into); fs.writeFileSync(path.join(into, 'mine.txt'), 'mine');
  for (const given of [into, path.join(into, 'openspec-build-mac')]) {
    const r = offload.bundle(given);
    assert.equal(r.dir, path.join(into, 'openspec-build-mac'));
    assert.deepEqual(fs.readdirSync(r.dir).sort(), ['README.md', 'offload-setup.command']);
    assert.equal(fs.readFileSync(path.join(into, 'mine.txt'), 'utf8'), 'mine');
  }
});
