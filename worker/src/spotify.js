// Spotify: the Worker's own login (PKCE with luna's Client ID, no secret), recently played
// tracks and the playing track. Tokens live in the `meta` table.
const ACCOUNTS = 'https://accounts.spotify.com';
const API = 'https://api.spotify.com/v1';
export const CALLBACK_PATH = '/spotify/callback';
const SCOPES = 'user-read-recently-played user-read-currently-playing';

export class LoginNeeded extends Error {}

async function getMeta(db, keys) {
  const { results } = await db.prepare(
    `SELECT key, value FROM meta WHERE key IN (${keys.map(() => '?').join(',')})`,
  ).bind(...keys).all();
  return Object.fromEntries(results.map((r) => [r.key, r.value]));
}

async function setMeta(db, values) {
  const rows = Object.entries(values);
  await db.prepare(
    // `WHERE true`: SQLite can't tell ON CONFLICT from a join clause after a bare SELECT.
    `INSERT INTO meta (key, value) SELECT value->>0, value->>1 FROM json_each(?) WHERE true
     ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).bind(JSON.stringify(rows)).run();
}

async function deleteMeta(db, keys) {
  await db.prepare(`DELETE FROM meta WHERE key IN (${keys.map(() => '?').join(',')})`).bind(...keys).run();
}

const base64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomString = () => base64url(crypto.getRandomValues(new Uint8Array(32)));

async function tokenRequest(fields) {
  const res = await fetch(`${ACCOUNTS}/api/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields),
  });
  const body = await res.json().catch(() => null);
  if (res.status === 400 && body?.error === 'invalid_grant') throw new LoginNeeded('Spotify login expired');
  if (!res.ok || !body?.access_token) throw new Error(`spotify token ${res.status}: ${body?.error ?? 'no JSON'}`);
  return body;
}

async function storeTokens(db, body, now) {
  await setMeta(db, {
    spotify_access: body.access_token,
    spotify_expires: now + Number(body.expires_in ?? 3600),
    // Only sometimes sent back; when it is, the old one stops working.
    ...(body.refresh_token ? { spotify_refresh: body.refresh_token } : {}),
  });
}

// Step 1: redirect to Spotify's consent page.
export async function loginUrl(env, origin) {
  const verifier = randomString();
  const state = randomString();
  const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  await setMeta(env.DB, { spotify_verifier: verifier, spotify_state: state });
  const url = new URL(`${ACCOUNTS}/authorize`);
  url.search = new URLSearchParams({
    client_id: env.SPOTIFY_CLIENT_ID,
    response_type: 'code',
    redirect_uri: origin + CALLBACK_PATH,
    code_challenge_method: 'S256',
    code_challenge: challenge,
    scope: SCOPES,
    state,
  });
  return url.toString();
}

// Step 2: Spotify sends the browser back with a code. The first account to sign in is pinned,
// so a later login (every 6 months) can't switch the Worker to someone else's listening.
export async function finishLogin(env, origin, code, state, now = Math.floor(Date.now() / 1000)) {
  const meta = await getMeta(env.DB, ['spotify_verifier', 'spotify_state', 'spotify_user']);
  if (!state || state !== meta.spotify_state) throw new Error('login expired, start again');
  const body = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: origin + CALLBACK_PATH,
    client_id: env.SPOTIFY_CLIENT_ID,
    code_verifier: meta.spotify_verifier,
  });
  const me = await (await fetch(`${API}/me`, { headers: { authorization: `Bearer ${body.access_token}` } })).json();
  if (!me?.id) throw new Error('could not read the Spotify account');
  if (meta.spotify_user && meta.spotify_user !== me.id) throw new Error('that is not the account this Worker belongs to');
  await storeTokens(env.DB, body, now);
  await setMeta(env.DB, { spotify_user: me.id });
  await deleteMeta(env.DB, ['spotify_verifier', 'spotify_state']);
}

export async function accessToken(env, now = Math.floor(Date.now() / 1000)) {
  const meta = await getMeta(env.DB, ['spotify_access', 'spotify_expires', 'spotify_refresh']);
  if (!meta.spotify_refresh) throw new LoginNeeded('not signed in to Spotify');
  if (meta.spotify_access && Number(meta.spotify_expires) > now + 60) return meta.spotify_access;
  try {
    const body = await tokenRequest({ grant_type: 'refresh_token', refresh_token: meta.spotify_refresh, client_id: env.SPOTIFY_CLIENT_ID });
    await storeTokens(env.DB, body, now);
    return body.access_token;
  } catch (err) {
    if (err instanceof LoginNeeded) await deleteMeta(env.DB, ['spotify_access', 'spotify_expires', 'spotify_refresh']);
    throw err;
  }
}

export async function signedIn(env) {
  return !!(await getMeta(env.DB, ['spotify_refresh'])).spotify_refresh;
}

async function get(env, path, now) {
  const token = await accessToken(env, now);
  const res = await fetch(API + path, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 204) return null;
  const body = await res.json().catch(() => null);
  if (!res.ok || !body) throw new Error(`spotify ${res.status}: ${body?.error?.message ?? 'no JSON'}`);
  return body;
}

// The 50 most recent plays (Spotify keeps no more), newest first.
export async function recentlyPlayed(env, now) {
  return (await get(env, '/me/player/recently-played?limit=50', now))?.items ?? [];
}

export async function currentlyPlaying(env, now) {
  const body = await get(env, '/me/player/currently-playing', now);
  return body?.is_playing && body.item?.type === 'track' ? row(body.item) : null;
}

// The ~300 px cover, close to Last.fm's "large" one that older rows have.
function cover(images) {
  const list = [...(images ?? [])].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  return (list.find((i) => (i.width ?? 0) >= 250) ?? list[list.length - 1])?.url ?? '';
}

// Like a Last.fm scrobble: the first artist only, as Spotify's own scrobbler sends it.
const row = (t) => ({
  artist: t.artists?.[0]?.name ?? '',
  track: t.name ?? '',
  album: t.album?.name ?? '',
  image: cover(t.album?.images),
});

// played_at is when Spotify logged the play (about when it ended), in ms.
export const mapPlays = (items) => items
  .filter((i) => i?.track && i.played_at)
  .map((i) => ({ ts: Math.floor(Date.parse(i.played_at) / 1000), ...row(i.track) }));

// Artist photos for the top lists, looked up by name with Spotify's search and kept in D1:
// a found photo for 30 days, "none found" for 7. At most `budget` lookups per call, so a long
// list fills over a few requests instead of making one slow. Without a Spotify login, or if a
// lookup fails, the artist simply has no photo yet.
const PHOTO_DAYS = 30;
const NO_PHOTO_DAYS = 7;

export async function artistPhotos(env, names, now = Math.floor(Date.now() / 1000), budget = 10) {
  const db = env.DB;
  const unique = [...new Set(names.filter(Boolean))];
  if (!unique.length) return {};
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS artist_photos (artist TEXT PRIMARY KEY, image TEXT NOT NULL, checked INTEGER NOT NULL) WITHOUT ROWID',
  ).run();
  const { results } = await db.prepare(
    `SELECT artist, image, checked FROM artist_photos WHERE artist IN (SELECT value FROM json_each(?))`,
  ).bind(JSON.stringify(unique)).all();
  const known = new Map(results.map((r) => [r.artist, r]));
  const fresh = (r) => r && now - r.checked < (r.image ? PHOTO_DAYS : NO_PHOTO_DAYS) * 86400;
  const todo = unique.filter((n) => !fresh(known.get(n))).slice(0, budget);

  if (todo.length && (await signedIn(env))) {
    const found = await Promise.all(todo.map((name) => findPhoto(env, name, now).catch(() => undefined)));
    const rows = todo.map((artist, i) => [artist, found[i]]).filter(([, image]) => image !== undefined);
    for (const [artist, image] of rows) known.set(artist, { artist, image, checked: now });
    if (rows.length) {
      await db.prepare(
        `INSERT INTO artist_photos (artist, image, checked) SELECT value->>0, value->>1, ? FROM json_each(?) WHERE true
         ON CONFLICT (artist) DO UPDATE SET image = excluded.image, checked = excluded.checked`,
      ).bind(now, JSON.stringify(rows)).run();
    }
  }
  return Object.fromEntries([...known].filter(([, r]) => r.image).map(([name, r]) => [name, r.image]));
}

// The ~300 px photo of the artist whose name matches (case aside), '' when there is none.
async function findPhoto(env, name, now) {
  const q = new URLSearchParams({ q: name, type: 'artist', limit: '5' });
  const items = (await get(env, `/search?${q}`, now))?.artists?.items ?? [];
  const match = items.find((a) => a?.name?.toLowerCase() === name.toLowerCase());
  return match ? cover(match.images) : '';
}
