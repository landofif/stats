import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { loginUrl, finishLogin, accessToken, LoginNeeded } from '../worker/src/spotify.js';
import { fakeD1, fakeSpotify } from './fixtures.js';

const realFetch = globalThis.fetch;
const ORIGIN = 'https://worker.example';
const NOW = 1_796_800_000;
let api;
let env;
const meta = async () => JSON.parse((await env.DB.prepare('SELECT json_group_object(key, value) AS m FROM meta').first()).m);

beforeEach(() => {
  api = fakeSpotify();
  globalThis.fetch = api.fetch;
  env = { DB: fakeD1(), SPOTIFY_CLIENT_ID: 'client-123' };
});
afterEach(() => { globalThis.fetch = realFetch; });

async function signIn() {
  const url = new URL(await loginUrl(env, ORIGIN));
  await finishLogin(env, ORIGIN, 'the-code', url.searchParams.get('state'), NOW);
  return url;
}

test('the login link uses PKCE S256 and the Worker callback', async () => {
  const url = new URL(await loginUrl(env, ORIGIN));
  const q = url.searchParams;
  assert.equal(url.origin + url.pathname, 'https://accounts.spotify.com/authorize');
  assert.equal(q.get('client_id'), 'client-123');
  assert.equal(q.get('redirect_uri'), `${ORIGIN}/spotify/callback`);
  assert.equal(q.get('code_challenge_method'), 'S256');
  const m = await meta();
  const expected = createHash('sha256').update(m.spotify_verifier).digest('base64url');
  assert.equal(q.get('code_challenge'), expected);
  assert.equal(q.get('state'), m.spotify_state);
  assert.match(q.get('scope'), /user-read-recently-played/);
});

test('finishing the login stores tokens, pins the account and forgets the verifier', async () => {
  await signIn();
  assert.deepEqual(api.tokenCalls[0], {
    grant_type: 'authorization_code', code: 'the-code', redirect_uri: `${ORIGIN}/spotify/callback`,
    client_id: 'client-123', code_verifier: api.tokenCalls[0].code_verifier,
  });
  const m = await meta();
  assert.equal(m.spotify_refresh, 'refresh-1');
  assert.equal(m.spotify_access, 'access-1');
  assert.equal(m.spotify_expires, NOW + 3600);
  assert.equal(m.spotify_user, 'luna');
  assert.equal(m.spotify_verifier, undefined);
});

test('a wrong state or a different account is refused', async () => {
  await loginUrl(env, ORIGIN);
  await assert.rejects(finishLogin(env, ORIGIN, 'code', 'forged', NOW), /login expired/);
  await signIn();
  api.user = 'someone-else';
  await assert.rejects(signIn(), /not the account/);
  assert.equal((await meta()).spotify_user, 'luna');
});

test('the access token is reused until it nearly expires, then refreshed', async () => {
  await signIn();
  assert.equal(await accessToken(env, NOW + 100), 'access-1');
  assert.equal(api.tokenCalls.length, 1);
  assert.equal(await accessToken(env, NOW + 3590), 'access-2');
  assert.deepEqual(api.tokenCalls[1], { grant_type: 'refresh_token', refresh_token: 'refresh-1', client_id: 'client-123' });
  assert.equal((await meta()).spotify_refresh, 'refresh-1', 'kept when Spotify sends none');
});

test('a rotated refresh token replaces the old one', async () => {
  await signIn();
  api.rotate = true;
  await accessToken(env, NOW + 4000);
  assert.equal((await meta()).spotify_refresh, 'refresh-2');
});

test('an expired login (invalid_grant) clears the tokens and asks for a new sign-in', async () => {
  await signIn();
  api.tokenError = 'invalid_grant';
  await assert.rejects(accessToken(env, NOW + 4000), LoginNeeded);
  const m = await meta();
  assert.equal(m.spotify_refresh, undefined);
  assert.equal(m.spotify_user, 'luna', 'the pinned account stays');
  await assert.rejects(accessToken(env, NOW + 4000), LoginNeeded);
});
