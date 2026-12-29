// Integration: the real Worker handlers against a fake Spotify (over fetch) and SQLite.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';
import { fakeD1, fakeSpotify, scrobble } from './fixtures.js';

const realFetch = globalThis.fetch;
const minutesAgo = (m) => Math.floor(Date.now() / 1000) - m * 60;
let api;
let env;

beforeEach(() => {
  api = fakeSpotify({
    plays: [
      scrobble(minutesAgo(10), 'Alpha', 'Song A', 'First'),
      scrobble(minutesAgo(20), 'Alpha', 'Song B', 'First'),
      scrobble(minutesAgo(30), 'Beta', 'Song C', 'Second'),
    ],
    playing: scrobble(0, 'Beta', 'Song D', 'Second'),
  });
  globalThis.fetch = api.fetch;
  env = { DB: fakeD1(), TZ_NAME: 'Europe/Zurich', SPOTIFY_CLIENT_ID: 'client-123' };
});
afterEach(() => { globalThis.fetch = realFetch; });

const get = async (path) => {
  const res = await worker.fetch(new Request(`https://worker.example${path}`, { redirect: 'manual' }), env);
  const body = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
  return { status: res.status, headers: res.headers, body };
};

async function signIn() {
  const login = await get('/spotify/login');
  assert.equal(login.status, 302);
  const state = new URL(login.headers.get('location')).searchParams.get('state');
  const done = await get(`/spotify/callback?code=abc&state=${state}`);
  assert.equal(done.status, 200);
  assert.match(done.body, /Signed in/);
}

test('nothing is synced before the Spotify sign-in', async () => {
  await worker.scheduled({}, env);
  assert.equal(api.calls.length, 0);
  assert.equal((await get('/summary')).body.spotify, false);
});

test('after signing in, the cron copies plays and the routes serve them', async () => {
  await signIn();
  await worker.scheduled({}, env);
  assert.ok(api.calls.some((c) => c.path.startsWith('/v1/me/player/recently-played') && c.auth === 'Bearer access-1'));

  const summary = await get('/summary');
  assert.equal(summary.headers.get('access-control-allow-origin'), '*');
  assert.equal(summary.body.count, 3);
  assert.equal(summary.body.backfillDone, true);
  assert.equal(summary.body.playcount, null);
  assert.equal(summary.body.spotify, true);
  assert.equal(JSON.stringify(summary.body).includes('access-1'), false, 'no tokens in public answers');

  const top = await get('/top?type=artists');
  assert.deepEqual(top.body.items.map((i) => [i.artist, i.plays]), [['Alpha', 2], ['Beta', 1]]);
  assert.match(top.headers.get('cache-control'), /max-age=60/);

  const { body: counts } = await get('/counts');
  assert.deepEqual([...counts.songs, ...counts.since].sort(), [['Alpha', 'Song A', 1], ['Alpha', 'Song B', 1], ['Beta', 'Song C', 1]]);

  const recent = await get('/recent?limit=2');
  assert.deepEqual(recent.body.nowPlaying, { artist: 'Beta', track: 'Song D', album: 'Second', image: 'https://img.example/large.jpg' });
  assert.deepEqual(recent.body.tracks.map((t) => t.track), ['Song A', 'Song B']);
});

test('/recent still answers from the database when Spotify is unreachable', async () => {
  await signIn();
  await worker.scheduled({}, env);
  globalThis.fetch = async () => { throw new Error('offline'); };
  const recent = await get('/recent');
  assert.equal(recent.status, 200);
  assert.equal(recent.body.nowPlaying, null);
  assert.equal(recent.body.tracks.length, 3);
});

test('a refused Spotify consent is shown, not stored', async () => {
  const res = await get('/spotify/callback?error=access_denied');
  assert.equal(res.status, 400);
  assert.match(res.body, /access_denied/);
});

test('bad requests get clear errors', async () => {
  assert.equal((await get('/top?type=genres')).status, 400);
  assert.equal((await get('/trends?bucket=year')).status, 400);
  assert.equal((await get('/nope')).status, 404);
  const post = await worker.fetch(new Request('https://worker.example/top', { method: 'POST' }), env);
  assert.equal(post.status, 405);
});

test('top artists carry their Spotify photo, kept in D1, and fall back to the cover', async () => {
  await signIn();
  await worker.scheduled({}, env);
  api.photos = { Alpha: 'https://img.example/alpha.jpg' };   // Beta: Spotify knows no such artist

  const top = await get('/top?type=artists');
  assert.deepEqual(top.body.items.map((i) => [i.artist, i.image]), [
    ['Alpha', 'https://img.example/alpha.jpg'],   // the 300 px one, not the tribute band's
    ['Beta', 'https://img.example/large.jpg'],
  ]);
  const searches = () => api.calls.filter((c) => c.path.startsWith('/v1/search')).length;
  assert.equal(searches(), 2);

  // Both answers, "none found" too, are remembered: a second request searches nothing.
  await get('/top?type=artists');
  assert.equal(searches(), 2);

  // Tracks and albums keep their covers and need no search.
  const tracks = await get('/top?type=tracks');
  assert.equal(tracks.body.items[0].image, 'https://img.example/large.jpg');
  assert.equal(searches(), 2);
});

test('top artists still answer without a Spotify login or when the search fails', async () => {
  await env.DB.prepare('INSERT INTO scrobbles VALUES (?, ?, ?, ?, ?, ?)').bind(minutesAgo(5), minutesAgo(5), 'Alpha', 'Song', 'First', 'https://img.example/large.jpg').run();
  const top = await get('/top?type=artists');
  assert.deepEqual(top.body.items.map((i) => [i.artist, i.image]), [['Alpha', 'https://img.example/large.jpg']]);

  await signIn();
  api.fetch = async () => { throw new Error('offline'); };
  globalThis.fetch = api.fetch;
  assert.equal((await get('/top?type=artists')).status, 200);
});
