// node --test test/  (the load of the computer in the header: readings, samples and the indicators of index.html)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import * as system from '../system.mjs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const sysItems = new Function(`${html.slice(html.indexOf('const rateText ='), html.indexOf('function sysDraw('))}; return sysItems;`)();

test('macOS: used memory without the file cache, and only the real network interfaces', () => {
  assert.equal(system.macMemory(`Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages wired down:                             20.
Pages purgeable:                              5.
File-backed pages:                            999.
Anonymous pages:                              100.
Pages occupied by compressor:                 10.`), 125 * 16384);
  assert.deepEqual(system.macNetwork(`Name  Mtu   Network    Address            Ipkts Ierrs Ibytes Opkts Oerrs Obytes Coll
lo0   16384 <Link#1>                      9 0 900 9 0 900 0
utun0 1380  <Link#15>                     7 0 70 7 0 70 0
en0   1500  <Link#12>  ec:2c:0d:5a:71:7c  5 0 500 3 0 300 0
en0   1500  192.168.5  192.168.5.41       5 - 500 3 - 300 -
en5*  1500  <Link#13>                     1 0 10 1 0 20 0`), { rx: 510, tx: 320 });
  assert.deepEqual([system.macMemory(''), system.macNetwork('')], [null, null]);
});
test('Linux: the same from /proc', () => {
  assert.equal(system.linuxMemory('MemTotal:       1000 kB\nMemFree:         100 kB\nMemAvailable:    400 kB\n'), 600 * 1024);
  assert.deepEqual(system.linuxNetwork('Inter-| Receive\n    lo: 9 0 0 0 0 0 0 0 9 0\n  eth0: 100 1 0 0 0 0 0 0 50 1\ndocker0: 7 0 0 0 0 0 0 0 7 0\n'), { rx: 100, tx: 50 });
});
test('a sample is the difference of two readings; a counter that starts again gives no rate', () => {
  const r = (t, busy, all, rx) => ({ t, cpu: { busy, all }, mem: 5, net: { rx, tx: 0 } });
  assert.deepEqual(system.sampleOf(r(0, 10, 100, 1000), r(2000, 60, 200, 5000)), { t: 2000, cpu: 50, mem: 5, rx: 2000, tx: 0 });
  assert.equal(system.sampleOf(r(0, 0, 1, 1000), r(2000, 0, 2, 10)).rx, null);
});
test('it samples while it is asked, keeps the time span and stops afterwards', { timeout: 20000 }, async (t) => {
  const s = system.create({ step: 60, span: 500, idle: 700 }); t.after(() => s.stop());
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  assert.deepEqual(s.view().samples, []);
  let v; for (let i = 0; i < 100 && !(v = s.view()).samples.length; i++) await wait(50);
  const x = v.samples.at(-1);
  assert.ok(x.mem > 0 && x.mem <= os.totalmem() && x.cpu >= 0 && x.cpu <= 100, JSON.stringify(x));
  await wait(1600); // nobody asked: over, and what is too old is gone
  assert.deepEqual(s.view().samples, []);
});
test('the indicators: the newest value, high load, and the right edge is now', () => {
  const d = { now: 120e3, span: 120e3, memTotal: 100, cores: 8, samples: [{ t: 60e3, cpu: 50, mem: 40, rx: 0, tx: 0 }, { t: 120e3, cpu: 95, mem: 40, rx: 2.5e6, tx: 5e5 }] };
  const [cpu, mem, net] = sysItems(d);
  assert.deepEqual([cpu, mem, net].map((x) => [x.id, x.now, x.hi]), [['cpu', '95%', true], ['mem', '40%', false], ['net', '3.0M', false]]);
  assert.match(cpu.line, /^M30\.0 8\.0L60\.0 1\.7$/);
  assert.match(net.tip[0], /↓ 2\.5MB\/s · ↑ 500KB\/s/);
  assert.equal(net.tip[1], 'last 2 minutes: 1.5MB/s on average, 3.0MB/s at most');
  assert.deepEqual(sysItems({ ...d, samples: [{ t: 1, cpu: 1, mem: 1, rx: null, tx: null }] }).map((x) => x.id), ['cpu', 'mem']); // no network known
  assert.deepEqual(sysItems({ ...d, samples: [] }), []);
});
