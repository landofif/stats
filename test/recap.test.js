import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';
import { insert } from '../worker/src/sync.js';
import { recap, longestStreak, midnight } from '../worker/src/recap.js';
import { fakeD1, scrobble } from './fixtures.js';

const TZ = 'Europe/Zurich';
const at = (iso) => Date.parse(iso) / 1000;
const NOW = at('2026-12-29T12:00:00Z');

async function dbWith(plays) {
  const db = fakeD1();
  await insert(db, plays, TZ);
  return db;
}

const PLAYS = [
  scrobble(at('2025-10-01T10:00:00Z'), 'Alpha', 'Old', 'First'),
  // 00:30 on 1 January in Zurich, still 2025 in UTC.
  scrobble(at('2025-12-31T23:30:00Z'), 'Alpha', 'Old', 'First'),
  scrobble(at('2026-03-01T10:00:00Z'), 'Beta', 'Song B', 'Second'),
  scrobble(at('2026-03-02T10:00:00Z'), 'Beta', 'Song B', 'Second'),
  scrobble(at('2026-03-03T10:00:00Z'), 'Beta', 'Song B', 'Second'),
  scrobble(at('2026-03-03T11:00:00Z'), 'Alpha', 'Fresh', 'First'),
  scrobble(at('2026-03-03T12:00:00Z'), 'Beta', 'Song B', 'Second'),
  // 00:30 on 1 January 2027 in Zurich.
  scrobble(at('2026-12-31T23:30:00Z'), 'Gamma', 'Next year', 'Third'),
];

test('a recap covers exactly the local year', async () => {
  const r = await recap(await dbWith(PLAYS), { year: 2026, tz: TZ, now: NOW });
  assert.deepEqual([r.plays, r.artists, r.songs, r.daysPlayed], [6, 2, 3, 4]);
  assert.deepEqual(r.topArtists.map((a) => [a.artist, a.plays]), [['Beta', 4], ['Alpha', 2]]);
  assert.deepEqual(r.topSongs.map((a) => [a.track, a.plays]), [['Song B', 4], ['Fresh', 1], ['Old', 1]]);
  assert.deepEqual(r.topAlbums.map((a) => [a.album, a.plays]), [['Second', 4], ['First', 2]]);
  assert.equal(r.months.length, 12);
  assert.deepEqual([r.months[0].plays, r.months[2].plays], [1, 5]);
});

test('discoveries are what was first heard that year', async () => {
  const r = await recap(await dbWith(PLAYS), { year: 2026, tz: TZ, now: NOW });
  assert.deepEqual([r.newArtistCount, r.newSongCount], [1, 2]);
  assert.deepEqual(r.newArtists.map((a) => a.artist), ['Beta']);
  // The history starts in 2025, so everything would be new there.
  const first = await recap(await dbWith(PLAYS), { year: 2025, tz: TZ, now: NOW });
  assert.deepEqual([first.plays, first.newArtistCount, first.newArtists], [1, null, []]);
});

test('the biggest day comes with its most played song, the streak with its dates', async () => {
  const r = await recap(await dbWith(PLAYS), { year: 2026, tz: TZ, now: NOW });
  assert.deepEqual([r.biggestDay.date, r.biggestDay.plays, r.biggestDay.song.track], ['2026-03-03', 3, 'Song B']);
  assert.deepEqual(r.streak, { days: 3, from: '2026-03-01', to: '2026-03-03' });
});

test('streaks run across months and clock changes; the first wins a tie', () => {
  assert.deepEqual(longestStreak(['2026-03-28', '2026-03-29', '2026-03-30', '2026-03-31', '2026-04-01', '2026-06-01']),
    { days: 5, from: '2026-03-28', to: '2026-04-01' });
  assert.deepEqual(longestStreak(['2026-01-01', '2026-01-03']), { days: 1, from: '2026-01-01', to: '2026-01-01' });
  assert.equal(longestStreak([]), null);
  assert.equal(midnight('2026-01-01', TZ), at('2025-12-31T23:00:00Z'));
  assert.equal(midnight('2026-07-01', TZ), at('2026-06-30T22:00:00Z'));
});

test('plays without an album count for the album the song is known from', async () => {
  const r = await recap(await dbWith([
    ...PLAYS,
    ...[1, 2, 3, 4].map((h) => scrobble(at(`2026-12-05T0${h}:00:00Z`), 'Alpha', 'Fresh', '', '')),
    scrobble(at('2026-12-05T06:00:00Z'), 'Delta', 'Never seen with an album', '', ''),
  ]), { year: 2026, tz: TZ, now: NOW });
  assert.deepEqual(r.topAlbums.map((a) => [a.album, a.plays]), [['First', 6], ['Second', 4]]);
});

test('/recap answers, is reused for hours, and handles empty and bad years', async () => {
  const env = { DB: await dbWith(PLAYS), TZ_NAME: TZ };
  const get = async (path) => {
    const res = await worker.fetch(new Request(`https://w.example${path}`), env);
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await get('/recap?year=2026')).body.plays, 6);
  await insert(env.DB, [scrobble(at('2026-05-01T10:00:00Z'), 'Beta', 'Song B')], TZ);
  assert.equal((await get('/recap?year=2026')).body.plays, 6);
  await env.DB.prepare('UPDATE cache SET at = at - 6 * 3600').run();
  assert.equal((await get('/recap?year=2026')).body.plays, 7);
  const empty = await get('/recap?year=2024');
  assert.deepEqual([empty.status, empty.body.plays], [200, 0]);
  assert.equal((await get('/recap?year=99999')).status, 400);
});
