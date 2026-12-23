CREATE TABLE IF NOT EXISTS scrobbles (
  ts INTEGER NOT NULL,   -- scrobble time, unix seconds (UTC)
  lt INTEGER NOT NULL,   -- ts shifted to wall-clock time in TZ_NAME, used for day/hour buckets
  artist TEXT NOT NULL,
  track TEXT NOT NULL,
  album TEXT NOT NULL,
  image TEXT NOT NULL,   -- cover URL from Last.fm, '' when it has none
  PRIMARY KEY (ts, artist, track)
) WITHOUT ROWID;

-- "Was this artist or song played before?" without reading the whole table.
CREATE INDEX IF NOT EXISTS scrobbles_song ON scrobbles (artist, track, ts);

-- Finished answers for long periods, which read the whole history (see cache.js).
CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value) WITHOUT ROWID;

-- Spotify artist photos for top lists, by artist name. image '' = looked up, none found.
CREATE TABLE IF NOT EXISTS artist_photos (
  artist TEXT PRIMARY KEY,
  image TEXT NOT NULL,
  checked INTEGER NOT NULL   -- unix seconds of the lookup
) WITHOUT ROWID;
