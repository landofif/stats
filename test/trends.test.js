// The phone site's Trends helpers. trends.js is a plain page script, so it runs in a VM here.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../trends.js', import.meta.url), 'utf8');
const Trends = vm.runInThisContext(`${source}\nTrends`);

test('a month or week opens as its own local days', () => {
  const march = Trends.rangeOf('2026-03', 'month');
  assert.equal(march.from, new Date(2026, 2, 1) / 1000);
  assert.equal(march.to, new Date(2026, 3, 1) / 1000);
  assert.equal(march.days, 31);
  const week = Trends.rangeOf('2026-03-30', 'week');
  assert.equal(week.to, new Date(2026, 3, 6) / 1000);
  assert.equal(week.days, 7);
});

test('steps cross years and months', () => {
  assert.equal(Trends.step('2026-01', 'month', -1), '2025-12');
  assert.equal(Trends.step('2025-12', 'month', 1), '2026-01');
  assert.equal(Trends.step('2026-03-30', 'week', 1), '2026-04-06');
  assert.equal(Trends.step('2026-01-05', 'week', -1), '2025-12-29');
});

test('only months and weeks open', () => {
  assert.deepEqual(['month', 'week', 'day'].map(Trends.canOpen), [true, true, false]);
});

const clock = Array.from({ length: 7 }, () => Array(24).fill(0));
clock[0][23] = 10; // Sunday, late night
clock[2][8] = 20; // Tuesday morning
clock[2][15] = 50; // Tuesday afternoon
clock[6][1] = 20; // Saturday, late night
const data = { plays: 100, songs: 40, artists: 20, newArtists: 5, clock };

test('the profile gives each habit its share', () => {
  const rows = Trends.profile(data, [{ plays: 30 }, { plays: 10 }], true);
  assert.deepEqual(Object.fromEntries(rows.map((r) => [r.label, r.value])), {
    'Late night': '30%', Mornings: '20%', Weekends: '30%', 'Busiest day': 'Tuesday',
    Replays: '2.5', 'Top 5 artists': '40%', Discovery: '25%',
  });
});

test('the profile leaves out what it cannot say', () => {
  const labels = Trends.profile(data, undefined, false).map((r) => r.label);
  assert.ok(!labels.includes('Discovery'));
  assert.ok(!labels.includes('Top 5 artists'));
  assert.deepEqual(Trends.profile({ plays: 0, clock }, [], true), []);
});
