import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sync } from '../worker/src/sync.js';
import { fakeD1, toPlay, scrobble, history, IMG } from './fixtures.js';

const NOW = 1_796_800_000;
const env = () => ({ DB: fakeD1(), TZ_NAME: 'Europe/Zurich' });
const from = (rows) => ({ fetchRecent: async () => rows.map(toPlay), now: NOW });
const stored = async (db) => (await db.prepare('SELECT ts, artist, track, album, image FROM scrobbles ORDER BY ts DESC').all()).results;

test('plays are stored like scrobbles: first artist, ~300 px cover, time from played_at', async () => {
  const e = env();
  const res = await sync(e, from([scrobble(NOW - 100, 'Radiohead', 'Identikit', 'A Moon Shaped Pool')]));
  assert.deepEqual(res, { count: 1, added: 1 });
  assert.deepEqual(await stored(e.DB), [{ ts: NOW - 100, artist: 'Radiohead', track: 'Identikit', album: 'A Moon Shaped Pool', image: IMG }]);
});

test('only plays newer than the newest stored row go in, so old Last.fm rows get no near-duplicates', async () => {
  const e = env();
  await sync(e, from([scrobble(NOW - 1000, 'Old', 'From Last.fm')]));
  const res = await sync(e, from([scrobble(NOW - 1200, 'Old', 'From Last.fm'), scrobble(NOW - 500), scrobble(NOW - 10)]));
  assert.equal(res.added, 2);
  assert.deepEqual((await stored(e.DB)).map((r) => r.ts), [NOW - 10, NOW - 500, NOW - 1000]);
});

test('a second run with nothing new adds nothing and keeps the count', async () => {
  const e = env();
  const plays = history(20, NOW - 60);
  await sync(e, from(plays));
  const res = await sync(e, from(plays));
  assert.deepEqual(res, { count: 20, added: 0 });
  const meta = await e.DB.prepare("SELECT json_group_object(key, value) AS m FROM meta").first();
  assert.deepEqual(JSON.parse(meta.m), { count: 20, backfill_done: 1, last_sync: NOW });
});

test('two tracks logged in the same second are both kept', async () => {
  const e = env();
  const res = await sync(e, from([scrobble(NOW - 50, 'A', 'One'), scrobble(NOW - 50, 'B', 'Two')]));
  assert.equal(res.count, 2);
});

test('rows store local wall-clock time', async () => {
  const e = env();
  const ts = Date.parse('2026-07-15T12:00:00Z') / 1000;
  await sync(e, { fetchRecent: async () => [toPlay(scrobble(ts))], now: ts + 60 });
  const row = await e.DB.prepare('SELECT lt - ts AS offset FROM scrobbles').first();
  assert.equal(row.offset, 7200);
});

test('items without a track or time are skipped', async () => {
  const e = env();
  await sync(e, { fetchRecent: async () => [{ played_at: null, track: null }, toPlay(scrobble(NOW - 5))], now: NOW });
  assert.equal((await stored(e.DB)).length, 1);
});
