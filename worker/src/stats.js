// Stats computed from the stored scrobbles.
import { bucketKey, bucketRange } from './time.js';
import { cached } from './cache.js';

const TOP = {
  artists: { cols: 'artist', where: '' },
  tracks: { cols: 'artist, track', where: '' },
  albums: { cols: 'artist, album', where: "AND album != ''" },
};
export const TOP_TYPES = Object.keys(TOP);

// True when `alias` (a row with these columns) has no play before the bound `ts`. For an artist
// this can read every play of theirs, so only ask once per artist or song, never once per play:
// that read 18 million rows for one year (2026-12-29). INDEXED BY makes a missing
// index an error: without it, every lookup would read the whole table, and D1's free plan stops
// all reads for the day after 5 million rows.
const notHeardBefore = (cols, alias) => `NOT EXISTS (
  SELECT 1 FROM scrobbles s INDEXED BY scrobbles_song
  WHERE ${cols.split(', ').map((c) => `s.${c} = ${alias}.${c}`).join(' AND ')} AND s.ts < ?)`;

// `image` is the cover played most in the period, so an artist gets their most played
// album's. Plays without a cover don't count. The play count is zero-padded in front of
// the URL so MAX() picks by count; SUBSTR cuts it off again.
// `onlyNew` keeps only what was first played in the period (nothing before `from`).
export async function top(db, { type, from, to, limit, onlyNew = false }) {
  const { cols, where } = TOP[type];
  // Albums aren't in the index, so they compare against one list of everything before `from`.
  const fresh = !onlyNew ? '' : type === 'albums'
    ? `HAVING (${cols}) NOT IN (SELECT ${cols} FROM scrobbles WHERE ts < ?)`
    : `HAVING ${notHeardBefore(cols, 'played')}`;
  const { results } = await db.prepare(
    `SELECT ${cols}, SUM(n) AS plays,
            COALESCE(SUBSTR(MAX(CASE WHEN image != '' THEN printf('%08d', n) || image END), 9), '') AS image
     FROM (SELECT ${cols}, image, COUNT(*) AS n, MAX(ts) AS last FROM scrobbles
           WHERE ts >= ? AND ts < ? ${where} GROUP BY ${cols}, image) played
     GROUP BY ${cols} ${fresh} ORDER BY plays DESC, MAX(last) DESC LIMIT ?`,
  ).bind(from, to, ...(onlyNew ? [from] : []), limit).all();
  return results;
}

const DAY = 86400;

// Every song with its play count: [[artist, track, plays], ...], plus what was played since
// that was counted, in the same shape. Counting reads the whole history, so it is done once a
// day; `since` reads only the newest plays, so the sum is always current.
// Counting stops an hour ago, since the sync stores a play some minutes after its time.
export async function counts(db, now) {
  const count = async (from, to) => {
    const { results } = await db.prepare(
      'SELECT artist, track, COUNT(*) AS plays FROM scrobbles WHERE ts >= ? AND ts < ? GROUP BY artist, track',
    ).bind(from, to).all();
    return results.map((r) => [r.artist, r.track, r.plays]);
  };
  const { until, songs } = await cached(db, { key: 'counts', from: 0, to: now, now, keep: DAY }, async () => {
    const until = now - 3600;
    return { until, songs: await count(0, until) };
  });
  return { songs, since: await count(until, now + 1) };
}

// Keys must match bucketKey() in time.js.
const BUCKET = {
  day: "strftime('%Y-%m-%d', lt, 'unixepoch')",
  week: "strftime('%Y-%m-%d', lt, 'unixepoch', 'weekday 0', '-6 days')",
  month: "strftime('%Y-%m', lt, 'unixepoch')",
};
export const BUCKETS = Object.keys(BUCKET);

// A song is its artist and title; char(31) can't appear in either.
const SONG = "artist || char(31) || track";

// Plays per bucket plus a weekday x hour grid (clock[0] is Sunday). Each bucket and the
// whole period also count different artists and songs, and the artists and songs first
// heard there (`newArtists`, `newSongs`). `start` is the first play of all, since "new"
// can only count from there.
export async function trends(db, { from, to, bucket, tz, now }) {
  const key = BUCKET[bucket];
  const firstOf = (cols) => db.prepare(
    `SELECT ${key} AS bucket, COUNT(*) AS n
     FROM (SELECT ${cols}, MIN(lt) AS lt FROM scrobbles WHERE ts >= ? AND ts < ? GROUP BY ${cols}) f
     WHERE ${notHeardBefore(cols, 'f')} GROUP BY 1`,
  ).bind(from, to, from).all();
  const [{ results }, { results: kinds }, total, { results: newArtists }, { results: newSongs }] = await Promise.all([
    db.prepare(
      `SELECT ${key} AS bucket,
              CAST(strftime('%w', lt, 'unixepoch') AS INTEGER) AS dow,
              CAST(strftime('%H', lt, 'unixepoch') AS INTEGER) AS hour,
              COUNT(*) AS plays
       FROM scrobbles WHERE ts >= ? AND ts < ? GROUP BY 1, 2, 3 ORDER BY 1`,
    ).bind(from, to).all(),
    db.prepare(
      `SELECT ${key} AS bucket, COUNT(DISTINCT artist) AS artists, COUNT(DISTINCT ${SONG}) AS songs
       FROM scrobbles WHERE ts >= ? AND ts < ? GROUP BY 1`,
    ).bind(from, to).all(),
    db.prepare(
      `SELECT COUNT(DISTINCT artist) AS artists, COUNT(DISTINCT ${SONG}) AS songs,
              (SELECT MIN(ts) FROM scrobbles) AS start
       FROM scrobbles WHERE ts >= ? AND ts < ?`,
    ).bind(from, to).first(),
    firstOf('artist'),
    firstOf('artist, track'),
  ]);

  const counts = new Map();
  const clock = Array.from({ length: 7 }, () => Array(24).fill(0));
  let plays = 0;
  for (const r of results) {
    counts.set(r.bucket, (counts.get(r.bucket) ?? 0) + r.plays);
    clock[r.dow][r.hour] += r.plays;
    plays += r.plays;
  }
  const empty = { artists: 0, songs: 0, newArtists: 0, newSongs: 0 };
  if (!plays) return { plays, ...empty, start: total?.start ?? null, buckets: [], clock };

  const extra = new Map();
  const add = (rows, field) => {
    for (const r of rows) {
      const e = extra.get(r.bucket) ?? { ...empty };
      e[field] = r[field] ?? r.n;
      extra.set(r.bucket, e);
    }
  };
  for (const r of kinds) extra.set(r.bucket, { ...empty, artists: r.artists, songs: r.songs });
  add(newArtists, 'newArtists');
  add(newSongs, 'newSongs');
  const sum = (rows) => rows.reduce((n, r) => n + r.n, 0);

  // "All time" (from 0) starts at the first scrobble, not in 1970.
  const first = from > 0 ? bucketKey(from, bucket, tz) : results[0].bucket;
  const last = bucketKey(Math.min(to - 1, now), bucket, tz);
  const buckets = bucketRange(first, last, bucket)
    .map((key) => ({ key, plays: counts.get(key) ?? 0, ...(extra.get(key) ?? empty) }));
  return {
    plays,
    artists: total.artists,
    songs: total.songs,
    newArtists: sum(newArtists),
    newSongs: sum(newSongs),
    start: total.start,
    buckets,
    clock,
  };
}

export async function status(db) {
  const row = await db.prepare(
    `SELECT (SELECT MIN(ts) FROM scrobbles) AS firstTs, (SELECT json_group_object(key, value) FROM meta) AS meta`,
  ).first();
  const meta = JSON.parse(row.meta);
  return {
    count: meta.count ?? 0,
    backfillDone: !!meta.backfill_done,
    lastSync: meta.last_sync ?? null,
    firstTs: row.firstTs,
  };
}
