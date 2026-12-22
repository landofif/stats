CREATE TABLE IF NOT EXISTS scrobbles (
  ts INTEGER NOT NULL,   -- scrobble time, unix seconds (UTC)
  lt INTEGER NOT NULL,   -- ts shifted to wall-clock time in TZ_NAME, used for day/hour buckets
  artist TEXT NOT NULL,
  track TEXT NOT NULL,
  album TEXT NOT NULL,
  image TEXT NOT NULL,   -- cover URL from Last.fm, '' when it has none
  PRIMARY KEY (ts, artist, track)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value) WITHOUT ROWID;

-- Spotify artist photos for top lists, by artist name. image '' = looked up, none found.
CREATE TABLE IF NOT EXISTS artist_photos (
  artist TEXT PRIMARY KEY,
  image TEXT NOT NULL,
  checked INTEGER NOT NULL   -- unix seconds of the lookup
) WITHOUT ROWID;
