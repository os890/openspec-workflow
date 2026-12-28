// node --test test/  (the disk space of a project from the start of a milestone to main)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as disk from '../disk.mjs';

const GB = 1048576;
test('the size at the start is recorded once; the comparison warns only above the limit', async (t) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'osd-disk-')), app = path.join(base, 'app');
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  fs.mkdirSync(app); fs.writeFileSync(path.join(app, 'a'), Buffer.alloc(300 * 1024, 1));
  const one = await disk.measure(app);
  assert.ok(one >= 300 && one < 400, String(one));
  fs.mkdirSync(`${app}.worktrees`); fs.writeFileSync(path.join(`${app}.worktrees`, 'b'), Buffer.alloc(500 * 1024, 1));
  fs.linkSync(path.join(app, 'a'), path.join(app, 'same'));
  const two = await disk.measure(app);
  assert.ok(two >= 800 && two < 1000, `the worktrees count, a second link does not: ${two}`);
  disk.record(base, 'M2', one); disk.record(base, 'M2', two); disk.record(base, '../x', 1);
  assert.deepEqual(disk.starts(base).map((x) => [x.id, x.kb]), [['M2', one]]);
  const start = { id: 'M2', kb: 5 * GB };
  assert.equal(disk.compare(start, 15 * GB, 10), null);
  assert.equal(disk.compare(start, 16 * GB, 10).milestone, 'M2');
  disk.setWarning(base, { milestone: 'M2' }); assert.equal(disk.warning(base).milestone, 'M2');
  assert.equal(disk.starts(base).length, 1, 'the warning is no milestone');
  disk.setWarning(base, null); assert.equal(disk.warning(base), null);
});
test('which milestones run, and which approval ends one', () => {
  const m = (id, status) => ({ id, status }), c = (milestone, status) => ({ milestone, status });
  assert.deepEqual(disk.running([{ milestones: [m('M1', 'complete'), m('M2', 'in progress'), m('M3', 'planned'), m('M4', 'planned'), m('M5', 'in review')], changes: [c('M4', 'in-progress'), c('M5', 'in-progress')] }, { milestones: [m('M2', 'in progress')] }]), ['M2', 'M4']);
  const approvals = [{ milestones: ['M2'], at: 5, merge: 'a' }, { milestones: ['M2'], at: 20, merge: 'b' }, { milestones: ['M3'], at: 30, merge: 'c' }];
  assert.equal(disk.approvalOf(approvals, { id: 'M2', at: 10 }).merge, 'b');
  assert.equal(disk.approvalOf(approvals, { id: 'M2', at: 25 }), undefined);
});
