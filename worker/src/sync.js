// Copies plays from Spotify's recently-played list into D1. Spotify keeps only the last 50,
// so the cron has to run more often than 50 songs take to play.
import { recentlyPlayed, mapPlays } from './spotify.js';
import { offsetSeconds } from './time.js';

export async function insert(db, tracks, tz) {
  if (!tracks.length) return 0;
  const rows = tracks.map((t) => [t.ts, t.ts + offsetSeconds(t.ts, tz), t.artist, t.track, t.album, t.image]);
  // One JSON parameter: D1 allows 100 bound parameters, a batch can need more.
  const res = await db.prepare(
    `INSERT OR IGNORE INTO scrobbles (ts, lt, artist, track, album, image)
     SELECT value->>0, value->>1, value->>2, value->>3, value->>4, value->>5 FROM json_each(?)`,
  ).bind(JSON.stringify(rows)).run();
  return res.meta.changes;
}

export async function sync(env, { fetchRecent = recentlyPlayed, now = Math.floor(Date.now() / 1000) } = {}) {
  const db = env.DB;
  const state = await db.prepare(
    `SELECT (SELECT MAX(ts) FROM scrobbles) AS hi, (SELECT value FROM meta WHERE key = 'count') AS count`,
  ).first();
  // Only plays after the newest stored one: older rows came from Last.fm (start times) or a
  // history import, and Spotify's times for the same plays differ by a few minutes.
  const plays = mapPlays(await fetchRecent(env, now)).filter((p) => state.hi == null || p.ts > state.hi);
  const count = (state.count ?? 0) + await insert(db, plays, env.TZ_NAME);
  await db.prepare(
    `INSERT INTO meta (key, value) VALUES ('count', ?), ('backfill_done', 1), ('last_sync', ?)
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).bind(count, now).run();
  return { count, added: plays.length };
}
