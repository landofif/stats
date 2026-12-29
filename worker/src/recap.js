// A year in one answer: the totals, the top lists, what was new, the biggest day and the
// longest streak. It reads the year's plays about a dozen times, so index.js keeps the answer.
import { offsetSeconds } from './time.js';
import { top, trends } from './stats.js';

const LISTED = 5; // artists, songs, albums and new artists each
const DAY = 86400;

// The unix time of local midnight at the start of 'YYYY-MM-DD'.
export function midnight(date, tz) {
  const wall = Date.parse(`${date}T00:00:00Z`) / 1000;
  const guess = wall - offsetSeconds(wall, tz);
  return wall - offsetSeconds(guess, tz);
}

const dayNumber = (date) => Date.parse(`${date}T00:00:00Z`) / 1000 / DAY;
export const nextDay = (date) => new Date((dayNumber(date) + 1) * DAY * 1000).toISOString().slice(0, 10);

// The longest run of days in a row, from sorted 'YYYY-MM-DD' dates; the first one on a tie.
export function longestStreak(dates) {
  let best = null;
  let from = null;
  let before = null;
  for (const date of dates) {
    if (before === null || dayNumber(date) !== dayNumber(before) + 1) from = date;
    const days = dayNumber(date) - dayNumber(from) + 1;
    if (!best || days > best.days) best = { days, from, to: date };
    before = date;
  }
  return best;
}

// Top albums, counting plays stored without an album (the ones imported from Spotify's data
// export) for the album the same song was last stored with. Songs never seen with one stay out.
async function topAlbums(db, { from, to }) {
  const [listed, { results: found }] = await Promise.all([
    top(db, { type: 'albums', from, to, limit: 200 }),
    db.prepare(
      `SELECT artist, album, SUM(n) AS plays FROM (
         SELECT m.artist, m.n, (SELECT s.album FROM scrobbles s INDEXED BY scrobbles_song
           WHERE s.artist = m.artist AND s.track = m.track AND s.album != '' ORDER BY s.ts DESC LIMIT 1) AS album
         FROM (SELECT artist, track, COUNT(*) AS n FROM scrobbles
               WHERE ts >= ? AND ts < ? AND album = '' GROUP BY artist, track) m)
       WHERE album IS NOT NULL GROUP BY artist, album`,
    ).bind(from, to).all(),
  ]);
  const key = (r) => JSON.stringify([r.artist, r.album]);
  const extra = new Map(found.map((r) => [key(r), r.plays]));
  return listed.map((a) => ({ ...a, plays: a.plays + (extra.get(key(a)) ?? 0) }))
    .sort((a, b) => b.plays - a.plays)
    .slice(0, LISTED);
}

export async function recap(db, { year, tz, now }) {
  const from = midnight(`${year}-01-01`, tz);
  const to = midnight(`${year + 1}-01-01`, tz);
  const period = { from, to };
  const [totals, { results: days }] = await Promise.all([
    trends(db, { ...period, bucket: 'month', tz, now }),
    db.prepare(
      "SELECT strftime('%Y-%m-%d', lt, 'unixepoch') AS date, COUNT(*) AS plays FROM scrobbles WHERE ts >= ? AND ts < ? GROUP BY 1 ORDER BY 1",
    ).bind(from, to).all(),
  ]);
  const { plays, artists, songs, start } = totals;
  if (!plays) return { year, from, to, start, plays };

  // In the year the history starts, everything is new, which says nothing.
  const compares = from > start;
  const [topArtists, topSongs, albums, newArtists] = await Promise.all([
    top(db, { type: 'artists', ...period, limit: LISTED }),
    top(db, { type: 'tracks', ...period, limit: LISTED }),
    topAlbums(db, period),
    compares ? top(db, { type: 'artists', ...period, limit: LISTED, onlyNew: true }) : [],
  ]);

  const biggest = days.reduce((a, b) => (b.plays > a.plays ? b : a));
  const [song] = await top(db, {
    type: 'tracks', from: midnight(biggest.date, tz), to: midnight(nextDay(biggest.date), tz), limit: 1,
  });
  return {
    year, from, to, start, plays, artists, songs,
    daysPlayed: days.length,
    newArtistCount: compares ? totals.newArtists : null,
    newSongCount: compares ? totals.newSongs : null,
    biggestDay: { ...biggest, song },
    streak: longestStreak(days.map((d) => d.date)),
    months: totals.buckets.map((b) => ({ key: b.key, plays: b.plays })),
    topArtists, topSongs, topAlbums: albums, newArtists,
  };
}
