// Test doubles: D1 on Node's built-in SQLite, and a made-up Spotify.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const schema = readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8');

export function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    all: async () => ({ results: db.prepare(sql).all(...args).map((r) => ({ ...r })) }),
    first: async () => db.prepare(sql).get(...args) ?? null,
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...args).changes) } }),
  });
  return { prepare: (sql) => stmt(sql), raw: db };
}

export const IMG = 'https://img.example/large.jpg';
export const scrobble = (ts, artist = 'Artist', track = `Track ${ts}`, album = 'Album', image = IMG) =>
  ({ ts, artist, track, album, image });

// `count` scrobbles, one every `step` seconds, ending at `end`.
export const history = (count, end, step = 200) =>
  Array.from({ length: count }, (_, i) => scrobble(end - i * step));

// A Spotify recently-played item for a scrobble-like row. The 300 px cover is `image`.
export const toPlay = (s) => ({
  played_at: new Date(s.ts * 1000).toISOString(),
  track: {
    type: 'track',
    name: s.track,
    artists: [{ name: s.artist }, { name: 'Featured' }],
    album: { name: s.album, images: [{ url: 'https://img.example/640.jpg', width: 640 }, { url: s.image ?? IMG, width: 300 }, { url: 'https://img.example/64.jpg', width: 64 }] },
  },
});

// Spotify's accounts and Web API behind fetch(). `plays` are scrobble-like rows; only the
// newest 50 are visible, like the real recently-played list.
export function fakeSpotify({ plays = [], playing = null, user = 'luna' } = {}) {
  const api = { plays, playing, user, calls: [], tokenCalls: [], tokenError: null, rotate: false };
  api.fetch = async (input, init = {}) => {
    const url = new URL(input);
    if (url.host === 'accounts.spotify.com' && url.pathname === '/api/token') {
      api.tokenCalls.push(Object.fromEntries(new URLSearchParams(init.body)));
      if (api.tokenError) return Response.json({ error: api.tokenError }, { status: 400 });
      const n = api.tokenCalls.length;
      return Response.json({ access_token: `access-${n}`, expires_in: 3600, ...(api.rotate || n === 1 ? { refresh_token: `refresh-${n}` } : {}) });
    }
    api.calls.push({ path: url.pathname + url.search, auth: init.headers?.authorization });
    if (url.pathname === '/v1/me') return Response.json({ id: api.user });
    if (url.pathname === '/v1/me/player/recently-played') {
      const items = [...api.plays].sort((a, b) => b.ts - a.ts).slice(0, 50).map(toPlay);
      return Response.json({ items });
    }
    if (url.pathname === '/v1/search') {
      const q = url.searchParams.get('q');
      const photo = api.photos?.[q];
      const items = photo === undefined ? [] : [{ name: q.toLowerCase(), images: photo ? [{ url: 'https://img.example/a640.jpg', width: 640 }, { url: photo, width: 320 }] : [] }];
      return Response.json({ artists: { items: [{ name: `${q} Tribute Band`, images: [{ url: 'https://img.example/wrong.jpg', width: 320 }] }, ...items] } });
    }
    if (url.pathname === '/v1/me/player/currently-playing') {
      return api.playing ? Response.json({ is_playing: true, item: toPlay(api.playing).track }) : new Response(null, { status: 204 });
    }
    return Response.json({ error: { message: 'not found' } }, { status: 404 });
  };
  return api;
}
