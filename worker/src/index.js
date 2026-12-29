// Routes, CORS and the scheduled sync. The stats are public (read-only); the only other
// routes are the Spotify sign-in, which only an account allowed in luna's Spotify app can finish.
import { sync } from './sync.js';
import { loginUrl, finishLogin, currentlyPlaying, signedIn, artistPhotos, CALLBACK_PATH } from './spotify.js';
import { cached, prepare } from './cache.js';
import { recap } from './recap.js';
import { top, trends, counts, status, TOP_TYPES, BUCKETS } from './stats.js';

// A recap reads the year many times over, so it is made at most this often.
const RECAP_SECONDS = 6 * 3600;

const json = (data, status = 200, maxAge = 0) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'cache-control': maxAge ? `public, max-age=${maxAge}` : 'no-store',
  },
});

const text = (body, status = 200) => new Response(body, { status, headers: { 'content-type': 'text/plain; charset=utf-8' } });

const int = (value, fallback) => (/^\d+$/.test(value ?? '') ? Number(value) : fallback);

async function route(url, env) {
  const q = url.searchParams;
  const now = Math.floor(Date.now() / 1000);
  const from = int(q.get('from'), 0);
  const to = int(q.get('to'), now + 1);

  switch (url.pathname) {
    case '/summary':
      // playcount/registered came from Last.fm, which needs Pro since 2026-12-01; kept as null for the apps.
      return json({ ...(await status(env.DB)), playcount: null, registered: null, spotify: await signedIn(env) });
    case '/recent': {
      // Stored plays, plus what is playing right now (null if Spotify can't say).
      const limit = Math.min(int(q.get('limit'), 50), 200);
      const { results } = await env.DB.prepare(
        'SELECT ts, artist, track, album, image FROM scrobbles ORDER BY ts DESC LIMIT ?',
      ).bind(limit).all();
      const nowPlaying = await currentlyPlaying(env).catch(() => null);
      return json({ nowPlaying, tracks: results });
    }
    case '/spotify/login':
      return Response.redirect(await loginUrl(env, url.origin), 302);
    case CALLBACK_PATH: {
      if (q.get('error')) return text(`Spotify said: ${q.get('error')}`, 400);
      await finishLogin(env, url.origin, q.get('code'), q.get('state'));
      return text('Signed in. The Worker now copies your Spotify plays every few minutes; you can close this tab.');
    }
    case '/top': {
      const type = q.get('type') ?? 'artists';
      if (!TOP_TYPES.includes(type)) return json({ error: 'unknown type' }, 400);
      const limit = Math.min(int(q.get('limit'), 50), 200);
      const onlyNew = q.get('new') === '1';
      let items = await cached(env.DB, { key: `top ${type} ${from} ${q.get('to')} ${limit} ${onlyNew}`, from, to, now },
        () => top(env.DB, { type, from, to, limit, onlyNew }));
      if (type === 'artists') {
        // An artist's own Spotify photo where there is one, else their most played cover.
        const photos = await artistPhotos(env, items.map((i) => i.artist), now).catch(() => ({}));
        items = items.map((i) => (photos[i.artist] ? { ...i, image: photos[i.artist] } : i));
      }
      return json({ items }, 200, 60);
    }
    case '/recap': {
      const year = int(q.get('year'), new Date(now * 1000).getUTCFullYear());
      if (year < 2000 || year > 2100) return json({ error: 'unknown year' }, 400);
      const data = await cached(env.DB, { key: `recap ${year}`, from: 0, to: now, now, keep: RECAP_SECONDS },
        () => recap(env.DB, { year, tz: env.TZ_NAME, now }));
      if (!data.plays) return json(data, 200, 60);
      const names = [...new Set([...data.topArtists, ...data.newArtists].map((a) => a.artist))];
      const photos = await artistPhotos(env, names, now).catch(() => ({}));
      const pictured = (list) => list.map((a) => ({ ...a, image: photos[a.artist] || a.image }));
      return json({ ...data, topArtists: pictured(data.topArtists), newArtists: pictured(data.newArtists) }, 200, 60);
    }
    case '/counts':
      return json(await counts(env.DB, now), 200, 60);
    case '/trends': {
      const bucket = q.get('bucket') ?? 'day';
      if (!BUCKETS.includes(bucket)) return json({ error: 'unknown bucket' }, 400);
      return json(await cached(env.DB, { key: `trends ${bucket} ${from} ${q.get('to')}`, from, to, now },
        () => trends(env.DB, { from, to, bucket, tz: env.TZ_NAME, now })), 200, 60);
    }
    default:
      return json({ error: 'not found' }, 404);
  }
}

export default {
  async fetch(request, env) {
    if (request.method !== 'GET') return json({ error: 'GET only' }, 405);
    try {
      return await route(new URL(request.url), env);
    } catch (err) {
      return json({ error: err.message }, 502);
    }
  },

  async scheduled(event, env) {
    // Copying plays matters more: Spotify forgets all but the last 50.
    await prepare(env.DB).catch((err) => console.error('prepare:', err.message));
    if (env.SPOTIFY_CLIENT_ID && await signedIn(env)) await sync(env);
  },
};
