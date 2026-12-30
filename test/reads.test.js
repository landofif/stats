// D1 bills rows read, and the free plan stops all reads for the day after 5 million.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';
import { insert } from '../worker/src/sync.js';
import { top, trends, counts } from '../worker/src/stats.js';
import { prepare } from '../worker/src/cache.js';
import { fakeD1, scrobble } from './fixtures.js';

const TZ = 'Europe/Zurich';
const NOW = Math.floor(Date.now() / 1000);
const DAY = 86400;

// A database that notes the query plan of everything it runs.
function watched() {
  const db = fakeD1();
  const plans = [];
  const ranges = []; // `from` of each song count
  const wrap = (sql, args = []) => {
    const real = () => (args.length ? db.prepare(sql).bind(...args) : db.prepare(sql));
    const run = (how) => async () => {
      if (/^SELECT artist, track, COUNT/.test(sql)) ranges.push(args[0]);
      if (/^\s*SELECT/.test(sql)) {
        const explain = db.prepare(`EXPLAIN QUERY PLAN ${sql}`);
        const { results } = await (args.length ? explain.bind(...args) : explain).all();
        plans.push(...results.map((r) => r.detail));
      }
      return real()[how]();
    };
    return { bind: (...a) => wrap(sql, a), all: run('all'), first: run('first'), run: run('run') };
  };
  return { prepare: (sql) => wrap(sql), plans, ranges };
}

const PLAYS = [
  scrobble(NOW - 200 * DAY, 'Alpha', 'Old'),
  scrobble(NOW - 5 * DAY, 'Alpha', 'Old'),
  scrobble(NOW - 4 * DAY, 'Alpha', 'Fresh'),
  scrobble(NOW - 3 * DAY, 'Beta', 'Fresh'),
];

test('a short period never reads the whole history', async () => {
  const db = watched();
  await insert(db, PLAYS, TZ);
  const period = { from: NOW - 30 * DAY, to: NOW + 1 };
  const t = await trends(db, { ...period, bucket: 'day', tz: TZ, now: NOW });
  assert.deepEqual([t.artists, t.songs, t.newArtists, t.newSongs], [2, 3, 1, 2]);
  const songs = await top(db, { type: 'tracks', ...period, limit: 9, onlyNew: true });
  assert.deepEqual(songs.map((s) => `${s.artist} ${s.track}`), ['Beta Fresh', 'Alpha Fresh']);
  assert.deepEqual((await top(db, { type: 'artists', ...period, limit: 9, onlyNew: true })).map((a) => a.artist), ['Beta']);
  assert.deepEqual(db.plans.filter((p) => /^SCAN (scrobbles|p|s)\b/.test(p)), []);
  assert.ok(db.plans.some((p) => /scrobbles_song/.test(p)));
});

test('new artists are looked up once each, not once per play', async () => {
  const db = fakeD1();
  await insert(db, Array.from({ length: 1000 }, (_, i) => scrobble(NOW - 5 * DAY + i, `Artist ${i % 4}`, `Song ${i % 20}`)), TZ);
  // Counts the index entries the "played before?" check looks at.
  let read = 0;
  db.raw.function('seen', (ts) => { read += 1; return ts; });
  const counting = { prepare: (sql) => db.prepare(sql.replace('s.ts < ?', 'seen(s.ts) < ?')) };
  const items = await top(counting, { type: 'artists', from: NOW - 30 * DAY, to: NOW, limit: 9, onlyNew: true });
  assert.equal(items.length, 4);
  assert.ok(read > 0 && read <= 1000, `${read} rows for 1000 plays`);
});

test('an all-time answer is reused, a short one is always fresh', async () => {
  const env = { DB: fakeD1(), TZ_NAME: TZ };
  await insert(env.DB, PLAYS, TZ);
  const plays = async (path) => (await (await worker.fetch(new Request(`https://w.example${path}`), env)).json());
  const week = `/trends?bucket=day&from=${NOW - 7 * DAY}`;
  assert.equal((await plays('/trends?bucket=month')).plays, 4);
  assert.equal((await plays(week)).plays, 3);
  await insert(env.DB, [scrobble(NOW - 60, 'Gamma', 'Newest')], TZ);
  assert.equal((await plays('/trends?bucket=month')).plays, 4);
  assert.equal((await plays(week)).plays, 4);
  await env.DB.prepare('UPDATE cache SET at = at - 1801').run();
  assert.equal((await plays('/trends?bucket=month')).plays, 5);
});

test('song counts are current, but the whole history is read only once a day', async () => {
  const db = watched();
  await insert(db, PLAYS, TZ);
  const total = async (now) => {
    const { songs, since } = await counts(db, now);
    const sum = {};
    for (const [artist, track, plays] of [...songs, ...since]) sum[`${artist} ${track}`] = (sum[`${artist} ${track}`] ?? 0) + plays;
    return sum;
  };
  assert.deepEqual(await total(NOW), { 'Alpha Old': 2, 'Alpha Fresh': 1, 'Beta Fresh': 1 });
  const wholeReads = () => db.ranges.filter((from) => from === 0).length;
  assert.equal(wholeReads(), 1);

  // Stored late, with a time before the last count.
  await insert(db, [scrobble(NOW - 600, 'Alpha', 'Old')], TZ);
  assert.equal((await total(NOW + 60))['Alpha Old'], 3);
  // Another long period clears old answers, but not this one.
  await worker.fetch(new Request('https://w.example/trends?bucket=month'), { DB: db, TZ_NAME: TZ });
  assert.equal((await total(NOW + 23 * 3600))['Alpha Old'], 3);
  assert.equal(wholeReads(), 1);
  assert.equal((await total(NOW + 25 * 3600))['Alpha Old'], 3);
  assert.equal(wholeReads(), 2);
});

test('the cron adds what an older database lacks', async () => {
  const env = { DB: fakeD1(), TZ_NAME: TZ };
  await env.DB.prepare('DROP INDEX scrobbles_song').run();
  await env.DB.prepare('DROP TABLE cache').run();
  await worker.scheduled({}, env);
  await prepare(env.DB); // again is harmless
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE name IN ('scrobbles_song', 'cache') ORDER BY 1").all();
  assert.deepEqual(results.map((r) => r.name), ['cache', 'scrobbles_song']);
});
