// Fills a gap in the history from Spotify's own data export (account → Privacy → download
// your data). Writes an SQL file to run with wrangler; nothing is sent anywhere by itself.
//
//   node tools/import-spotify-history.js --from 2026-12-01T11:12:00Z [--to ISO] [--tz Europe/Zurich] <export files…> > gap.sql
//   ./node_modules/.bin/wrangler d1 execute lastfm-stats --remote --file gap.sql --config worker/wrangler.jsonc
//
// Reads both formats: "Extended streaming history" (Streaming_History_Audio_*.json) and the
// basic account data (StreamingHistory_music_*.json, minute precision, no albums).
import { readFileSync } from 'node:fs';
import { offsetSeconds } from '../worker/src/time.js';

// Plays shorter than this don't count, like Spotify's recently-played list.
export const MIN_MS = 30_000;
// A play this close to a stored one with the same artist and track is the same play.
export const SAME_PLAY_SECONDS = 300;

// One export entry as a row like the Worker stores, or null for podcasts and short plays.
export function toRow(e) {
  if (e.ts !== undefined) { // extended format; `ts` is when the play ended
    if (!e.master_metadata_track_name || (e.ms_played ?? 0) < MIN_MS) return null;
    return { ts: Math.floor(Date.parse(e.ts) / 1000), artist: e.master_metadata_album_artist_name ?? '', track: e.master_metadata_track_name, album: e.master_metadata_album_album_name ?? '', image: '' };
  }
  if (e.endTime !== undefined) { // basic format, "YYYY-MM-DD HH:MM" in UTC
    if (!e.trackName || (e.msPlayed ?? 0) < MIN_MS) return null;
    return { ts: Math.floor(Date.parse(e.endTime.replace(' ', 'T') + ':00Z') / 1000), artist: e.artistName ?? '', track: e.trackName, album: '', image: '' };
  }
  return null;
}

export function rowsFrom(entries, { from = 0, to = Infinity } = {}) {
  return entries.map(toRow).filter((r) => r && r.artist && r.ts >= from && r.ts < to).sort((a, b) => a.ts - b.ts);
}

// One statement per batch: rows near an existing play of the same track are skipped, so the
// rows the Worker already copied (with slightly different times) aren't doubled. The check is a
// range on `ts` so it uses an index: D1 bills every row read, and ABS() would read the
// whole table for each imported play.
export function toSql(rows, tz, batch = 500) {
  const out = [];
  for (let i = 0; i < rows.length; i += batch) {
    const json = JSON.stringify(rows.slice(i, i + batch).map((r) => [r.ts, r.ts + offsetSeconds(r.ts, tz), r.artist, r.track, r.album, r.image]));
    out.push(`INSERT OR IGNORE INTO scrobbles (ts, lt, artist, track, album, image)
SELECT j.value->>0, j.value->>1, j.value->>2, j.value->>3, j.value->>4, j.value->>5 FROM json_each('${json.replace(/'/g, "''")}') AS j
WHERE NOT EXISTS (SELECT 1 FROM scrobbles s WHERE s.artist = j.value->>2 AND s.track = j.value->>3 AND s.ts > (j.value->>0) - ${SAME_PLAY_SECONDS} AND s.ts < (j.value->>0) + ${SAME_PLAY_SECONDS});`);
  }
  out.push("INSERT INTO meta (key, value) VALUES ('count', (SELECT COUNT(*) FROM scrobbles)) ON CONFLICT (key) DO UPDATE SET value = excluded.value;");
  return out.join('\n');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const opt = (name) => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  const from = opt('--from');
  const to = opt('--to');
  const tz = opt('--tz') ?? 'Europe/Zurich';
  if (!from || !args.length) {
    console.error('usage: node tools/import-spotify-history.js --from ISO [--to ISO] [--tz ZONE] <files…> > gap.sql');
    process.exit(2);
  }
  const entries = args.flatMap((f) => JSON.parse(readFileSync(f, 'utf8')));
  const rows = rowsFrom(entries, { from: Date.parse(from) / 1000, to: to ? Date.parse(to) / 1000 : Infinity });
  console.error(`${rows.length} plays between ${from} and ${to ?? 'now'}`);
  process.stdout.write(toSql(rows, tz) + '\n');
}
