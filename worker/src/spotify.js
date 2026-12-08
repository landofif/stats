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
