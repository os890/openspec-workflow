// node --test test/  (the axis of the cumulative flow: the functions of index.html, without a browser)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const cut = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
const { dayAxis, forecastAxis } = new Function('hhmm', 'whenFmt', `${cut('function timeTicks(', '// Per change: first time')}${cut('function dayAxis(', '// Shared axis frame')}; return { dayAxis, forecastAxis };`)((t) => new Date(t).getHours() + 'h', () => 'eta');
const t = (day, h, m = 0) => new Date(2026, 11, day, h, m).getTime();

test('days without changes are left out; every other day is as wide as the next', () => {
  const x = dayAxis([t(13, 2), t(13, 4, 30), t(24, 16, 10), t(24, 21, 20)], t(26, 12));
  assert.deepEqual([t(13, 2), t(13, 5), t(18, 0), t(24, 16), t(24, 19), t(24, 22), t(26, 12)].map(x.at), [0, .5, .5, .5, .75, 1, 1]);
  assert.deepEqual(x.breaks, [t(24, 16)]);
});
test('days in a row have no break; a single change and one a moment ago have a width', () => {
  const x = dayAxis([t(23, 9), t(24, 10, 5)], t(24, 10, 5));
  assert.deepEqual(x.breaks, []);
  assert.ok(x.at(t(23, 9, 30)) > 0 && x.at(t(23, 9, 30)) < .5);
  assert.equal(x.at(t(24, 10, 5)), 1);
  assert.equal(dayAxis([t(24, 10)], t(24, 10)).at(t(24, 10)), 0);
});
test('never backwards, whatever the times', () => {
  const ts = Array.from({ length: 60 }, (_, i) => t(1, 0) + i * i * 737e3), x = dayAxis(ts, ts.at(-1) + 9e6);
  const at = Array.from({ length: 900 }, (_, i) => x.at(ts[0] + (i * (ts.at(-1) - ts[0])) / 899));
  assert.ok(at.every((v, i) => v >= 0 && v <= 1 && (!i || v >= at[i - 1])));
});
test('labels: the days, with hours when there is room, not more than fit', () => {
  const few = dayAxis([t(13, 2), t(13, 9), t(24, 10), t(24, 21)], t(24, 22)).ticks(10);
  assert.ok(few.length > 4 && few.length <= 12 && few.some((k) => /h$/.test(k.label)));
  const many = dayAxis(Array.from({ length: 30 }, (_, i) => t(1 + i, 9)), t(31, 0)).ticks(8);
  assert.ok(many.length <= 8 && many.every((k) => !/h$/.test(k.label)));
});
test('a forecast gets the right quarter, however far away it is', () => {
  const now = t(24, 22), days = dayAxis([t(13, 2), t(13, 4, 30), t(24, 16, 10), t(24, 21, 20)], now);
  for (const eta of [t(24, 23), t(30, 22)]) {
    const x = forecastAxis(days, now, eta);
    assert.deepEqual([t(13, 2), t(24, 16), now, (now + eta) / 2, eta].map(x.at), [0, .375, .75, .875, 1]);
    assert.deepEqual([x.breaks, x.ticks(8).at(-1)], [[t(24, 16), now], { t: eta, label: 'eta' }]);
  }
});
