// node --test test/  (the axis of the cumulative flow: the functions of index.html, without a browser)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const cut = (from, to) => html.slice(html.indexOf(from), html.indexOf(to));
const { dayAxis, forecastAxis, timeFrame } = new Function('hhmm', 'whenFmt', `${cut('function timeTicks(', '// Per change: first time')}${cut('function dayAxis(', '// ---- cumulative flow')}; return { dayAxis, forecastAxis, timeFrame };`)((t) => new Date(t).getHours() + 'h', () => 'eta');
const at = (x) => (v) => Math.round(x.at(v) * 1000) / 1000;
const t = (day, h, m = 0) => new Date(2026, 11, day, h, m).getTime();

test('pauses without changes are left out; the latest day is the widest', () => {
  const x = dayAxis([t(13, 2), t(13, 4, 30), t(24, 16, 10), t(24, 21, 20)], t(26, 12)); // 5 minutes each
  assert.deepEqual([t(13, 2), t(13, 2, 5), t(13, 4, 30), t(13, 5), t(18, 0), t(24, 16, 10), t(24, 17), t(24, 21, 20), t(24, 21, 25), t(26, 12)].map(at(x)), [0, .167, .167, .333, .333, .333, .667, .667, 1, 1]);
  assert.deepEqual(x.breaks, [t(13, 4, 30), t(24, 16, 10), t(24, 21, 20)]);
  const y = dayAxis([1, 2, 3].map((d) => t(d, 9)), t(9, 9));
  assert.deepEqual([1, 2, 3].map((d) => t(d, 9)).map(at(y)), [0, .182, .455]); // 1/3 : 1/2 : 1
  const z = dayAxis([t(13, 2), ...Array.from({ length: 20 }, (_, i) => t(24, 10, i * 5))], t(24, 12));
  assert.equal(at(z)(t(24, 10)), .07); // only planned on the 13th: a strip
});
test('it starts at the first change, not at the full hour, and a long wait before the work is short', () => {
  const x = dayAxis([t(24, 16, 38), t(24, 21, 50), ...Array.from({ length: 6 }, (_, i) => t(24, 22, i * 10))], t(24, 23, 9));
  assert.deepEqual([t(24, 16, 38), t(24, 21, 50), t(24, 22, 55), t(24, 23, 9)].map(at(x)), [0, .071, 1, 1]);
});
test('no break without a pause, also over midnight; a single change and one a moment ago have a width', () => {
  assert.deepEqual(dayAxis([t(23, 23, 40), t(23, 23, 54), t(24, 0, 5)], t(24, 1)).breaks, []);
  const x = dayAxis([t(23, 9), t(24, 10, 5)], t(24, 10, 5));
  assert.ok(x.at(t(23, 9, 2)) > 0 && x.at(t(23, 9, 2)) < x.at(t(24, 10, 5)) && x.at(t(24, 10, 5)) < .5);
  assert.equal(dayAxis([t(24, 10)], t(24, 10)).at(t(24, 10)), 0);
});
test('a day that began a moment ago does not take the width of the busy one before', () => {
  const x = dayAxis([...Array.from({ length: 40 }, (_, i) => t(24, 12, i * 10)), t(25, 0, 48), t(25, 0, 50)], t(25, 1, 27));
  assert.equal(at(x)(t(25, 0, 48)), .625); // .5 : .3
});
test('many short pauses are no stripes: the dashed lines keep a distance, those between days come first', () => {
  const ts = Array.from({ length: 200 }, (_, i) => t(13, 0) + i * 80 * 60e3), now = ts.at(-1) + 3600e3, axis = dayAxis(ts, now);
  const f = timeFrame(1140, 240, ts[0], now, 100, { axis }), xs = [...f.grid.matchAll(/ch-skip" x1="([\d.]+)"/g)].map((m) => +m[1]).sort((a, b) => a - b);
  assert.ok(axis.breaks.length > 150 && xs.length > 8 && xs.every((v, i) => !i || v - xs[i - 1] >= 48), xs.join());
  assert.ok(xs.some((v) => Math.abs(v - f.x(axis.days.at(-1))) < .01));
  assert.ok(!timeFrame(500, 200, 0, 9e6, 5).grid.includes('ch-skip'));
});
test('work in progress stays visible among many tickets', () => {
  const { bandEdges } = new Function(`${cut('function bandEdges(', 'function cfdChart(')}; return { bandEdges };`)();
  const thin = [false, true, true, true, false], y = (v) => 200 - v; // 1 px per ticket
  assert.deepEqual(bandEdges([96, 0, 1, 1, 18], thin, y, 5), [104, 104, 99, 94, 84]); // the draft gives the room, the top stays
  assert.deepEqual(bandEdges([96, 0, 1, 0, 0], thin, y, 5), [104, 104, 99, 99, 99]);
  assert.deepEqual(bandEdges([2, 1, 0, 1, 3], thin, (v) => 200 - 20 * v, 5), [160, 140, 140, 120, 60]); // enough room: true to scale
});
test('the flow only rises, in focus mode too: the archived tickets stay in it', () => {
  const H = 3600e3, t0 = t(24, 8);
  const names = Array.from({ length: 6 }, (_, i) => `c${i}`), times = new Map(names.map((x, i) => [x, { draft: t0 + (i > 2 ? 2.5 * H : 0), archived: t0 + (i + 1) * H }]));
  const flow = (boardFocus) => {
    const geo = new Map(), statusAt = (o, at) => (at >= o.archived ? 'archived' : at >= o.draft ? 'draft' : null);
    new Function('ui', 'chartGeo', 'statusAt', 'whenFmt', 'timeFrame', 'dayAxis', `${html.slice(html.indexOf('const CF = ['), html.indexOf('\n', html.indexOf('const CF_VAR =')))}\n${cut('function bandEdges(', '// ---- milestone burn-up')}; return cfdChart;`)({ boardFocus }, geo, statusAt, () => '', timeFrame, dayAxis)({}, new Set(names), times, 900);
    return geo.get('cfd').rows.map((r) => r.lines.slice(1).reduce((a, l) => a + Number(l.split(': ')[1]), 0));
  };
  const all = flow(true);
  assert.ok(all.at(-1) === 6 && all.every((v, i) => !i || v >= all[i - 1]), all.join());
  assert.deepEqual(flow(false), all);
});
test('never backwards, whatever the times', () => {
  const ts = Array.from({ length: 60 }, (_, i) => t(1, 0) + i * i * 737e3), x = dayAxis(ts, ts.at(-1) + 9e6);
  const at = Array.from({ length: 900 }, (_, i) => x.at(ts[0] + (i * (ts.at(-1) - ts[0])) / 899));
  assert.ok(at.every((v, i) => v >= 0 && v <= 1 && (!i || v >= at[i - 1])));
});
test('labels: the days, with hours when there is room, not more than fit', () => {
  const few = dayAxis([t(13, 2), t(13, 9), t(24, 10), t(24, 21)], t(24, 22)).ticks(10);
  assert.ok(few.length === 4 && few.filter((k) => !/h$/.test(k.label)).length === 2 && few.some((k) => /h$/.test(k.label)));
  const many = dayAxis(Array.from({ length: 30 }, (_, i) => t(1 + i, 9)), t(31, 0)).ticks(8);
  assert.ok(many.length > 2 && many.length <= 10 && many.findLast((k) => !/h$/.test(k.label)).t === t(30, 9), JSON.stringify(many));
});
test('a forecast gets the right quarter, however far away it is', () => {
  const now = t(24, 22), days = dayAxis([t(13, 2), t(13, 4, 30), t(24, 16, 10), t(24, 21, 20)], now);
  for (const eta of [t(24, 23), t(30, 22)]) {
    const x = forecastAxis(days, now, eta);
    assert.deepEqual([t(13, 2), t(24, 16, 10), now, (now + eta) / 2, eta].map(at(x)), [0, .25, .75, .875, 1]);
    assert.deepEqual([x.breaks, x.ticks(8).at(-1)], [[t(13, 4, 30), t(24, 16, 10), t(24, 21, 20), now], { t: eta, label: 'eta' }]);
  }
});

test('the axis of the cycle times: one scale, pauses are a small gap, and a pixel leads back to its time', () => {
  const { workAxis } = new Function('hhmm', 'whenFmt', `${cut('function timeTicks(', '// Per change: first time')}${cut('function workAxis(', '// the part of the time picked')}; return { workAxis };`)((t) => new Date(t).getHours() + 'h', () => 'start');
  const H = 3600e3, at = (h) => new Date(2027, 0, 1).getTime() + h * H, near = (a, b, d = 1) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);
  const x = workAxis([[at(1), at(2)], [at(2.5), at(3)], [at(20), at(22)]], at(1), at(22), 816);
  assert.equal(x.breaks.length, 1);
  near(x.at(at(1)), 0); near(x.at(at(22)), 816);
  near(x.at(at(2)) - x.at(at(1)), x.at(at(22)) - x.at(at(21))); // an hour is as wide everywhere
  near(x.breaks[0].w, 16); assert.ok(x.at(at(10)) > x.at(at(3.04)) && x.at(at(10)) < x.at(at(20)));
  for (const h of [1, 2.2, 3, 10, 20, 21.5]) near(x.time(x.at(at(h))), at(h), 1000);
  const none = workAxis([], at(1), at(2), 100); assert.deepEqual([none.at(at(1.5)), none.breaks], [50, []]); // a picked span in which nothing was recorded
  for (const [i, a] of x.ticks.entries()) for (const b of x.ticks.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= a.w + b.w);
});

test('the page loads nothing from elsewhere: it works without a connection', () => {
  const page = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), dir = new URL('../fonts/', import.meta.url), css = fs.readFileSync(new URL('fonts.css', dir), 'utf8');
  assert.deepEqual(page.match(/<(?:link|script|img|iframe)\b[^>]*(?:href|src)=["']?(?:https?:)?\/\/[^>]*>|@import[^;]*;|url\(["']?(?:https?:)?\/\/[^)]*\)/g), null);
  const files = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]);
  assert.ok(files.length > 20);
  for (const f of files) assert.ok(/^[\w-]+\.woff2$/.test(f) && fs.existsSync(new URL(f, dir)), f);
  // the first font of every font token is there
  for (const [, family] of page.matchAll(/--font-\w+: "([^"]+)"/g)) assert.ok(css.includes(`'${family}'`), family);
});
