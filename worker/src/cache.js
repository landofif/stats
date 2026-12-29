// Keeps D1 row reads down: the free plan allows 5 million a day and then refuses every read
// until midnight UTC. A long period reads the whole history several times over, so its answer
// is stored and reused. Short periods are cheap and always computed fresh.
const LONG = 60 * 86400;
export const KEEP_SECONDS = 1800;

// `keep` is how long this answer lasts. An entry is dropped KEEP_SECONDS after its `at`, so one
// that lasts longer gets an `at` in the future.
export async function cached(db, { key, from, to, now, keep = KEEP_SECONDS }, compute) {
  if (to - from <= LONG) return compute();
  const hit = await db.prepare('SELECT body FROM cache WHERE key = ? AND at > ?').bind(key, now - KEEP_SECONDS).first();
  if (hit) return JSON.parse(hit.body);
  const data = await compute();
  await db.prepare('DELETE FROM cache WHERE at <= ?').bind(now - KEEP_SECONDS).run();
  await db.prepare('INSERT OR REPLACE INTO cache (key, at, body) VALUES (?, ?, ?)').bind(key, now + keep - KEEP_SECONDS, JSON.stringify(data)).run();
  return data;
}

// What an older database lacks (same as schema.sql). Costs nothing once it exists.
export async function prepare(db) {
  await db.prepare('CREATE INDEX IF NOT EXISTS scrobbles_song ON scrobbles (artist, track, ts)').run();
  await db.prepare('CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, at INTEGER NOT NULL, body TEXT NOT NULL) WITHOUT ROWID').run();
}
