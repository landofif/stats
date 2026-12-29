# lastfm-stats docs

## What it does
Shows listening stats for one person in three views (phone site, desktop app, and Needle's Stats page):
- **Recent**: what's playing now (live from Spotify) and the last 100 stored plays.
- **Top**: artists, tracks or albums for a period (7 days to all time, or a custom range).
- **Trends**: plays per day, week or month, plus a weekday x hour listening clock. The phone site has Needle's newer version (2026-12-29; the desktop app here doesn't): artists over time with the new ones marked, a listening profile, and a month or week that opens on its own with its top artists, songs, albums and "New to you". A month opens on one tap; week bars are too thin for that, so the first tap picks one and "Open" (or a second tap) opens it. The opened period is a browser history entry, so the phone's back swipe closes it. Needle's top genres are missing here: they need a Spotify login, which the site doesn't have.
- **Recap** (phone site and Needle): one year: totals, top 5 artists, songs and albums, biggest day, longest streak, new discoveries, plays per month. In January it still opens on the year that just ended; chips pick the other years.

## Why a Worker with its own database
The Worker copies every play into D1 once and then answers any range from that copy, and it keeps the Spotify login out of this public repo. Reading the stats needs no login.

## Where the plays come from
- Until 2026-12-01: Last.fm (`user.getRecentTracks`). Since 2026-12-01 Last.fm answers every read with `403 Pro Required` unless the API key's owner pays for Pro; scrobbling itself stays free. Those 22,883 rows stay as they are.
- Since 2026-12-08: Spotify's recently-played list (`GET /me/player/recently-played?limit=50`), polled every 2 minutes by the cron. Spotify keeps only the last 50 plays (each ≥30 s), so a Worker outage longer than ~50 songs loses plays; fill such gaps with the importer below.
- Gaps: `tools/import-spotify-history.js` turns Spotify's data export into SQL. It skips plays within 5 minutes of a stored play of the same track, so overlapping with the Worker's rows is safe.

## Artist photos
`/top?type=artists` gives each artist's Spotify photo as `image` (search by name, exact match ignoring case, the ~300 px image), else their most played cover as before. Lookups are kept in D1 `artist_photos`: a photo for 30 days, "none found" for 7. At most 10 searches per request, so a long list fills over a few loads. Without a Spotify login, or when a search fails, covers are used. The table is also created on first use, so an existing database needs no migration. Last.fm can't do this: its API has returned a placeholder star for artist images since 2019, and reads need Pro since 2026-12-01.

## Key files
- `worker/src/index.js` – routes, CORS, the scheduled sync.
- `worker/src/sync.js` – the sync (see below).
- `worker/src/stats.js` – SQL for top lists and trends.
- `worker/src/recap.js` – the year recap: local year bounds, streaks, albums for plays without one.
- `worker/src/cache.js` – stored answers for long periods, and the index/table an older database lacks.
- `worker/src/spotify.js` – Spotify sign-in (PKCE), token refresh, recently played, now playing.
- `tools/import-spotify-history.js` – gap import from Spotify's data export.
- `worker/src/time.js` – local-time offset and bucket keys.
- `worker/schema.sql` – tables `scrobbles`, `meta`, `artist_photos` and `cache`, index `scrobbles_song`.
- `trends.js` – the site's Trends helpers, ported from Needle's `qml/trends.js` (change both together).
- `app.js`, `style.css`, `index.html` – phone site.
- `desktop/qml/*.qml`, `desktop/main.cpp` – desktop app.

## Look
The phone site follows the cover of Deathbrain's "a slice of life" (2026-12-21): a sky gradient from blue through haze to a pink-cream glow, frosted white cards with a white hairline, a deep sky blue as the one accent (now playing, the picked chip and tab, number one in Top), a thin gold like the cover's orbit (the dot after the title, the ring around the now-playing cover, which is round like the moon), an italic serif title over the system sans, faint petals behind the page. Rounder corners (18 px panels, 12 px chips). In dark mode the same field after sunset: deep blue to violet. Charts: bars and the listening clock use the accent. Motion: 300 ms fades and an 8 px rise. Load errors show "Try again".
- Site colours live in `style.css` (`:root`, plus a dark-mode block). They no longer mirror Needle's `qml/Theme.qml` (Needle's own restyle is still to do). The desktop app here (`desktop/qml/Theme.qml`) still has the older pink and blue look.
- Font is Fira Sans (Google Fonts) on the site; the desktop app still uses Rubik. Desktop sidebar icons are ligatures of the installed Material Symbols Rounded font.

## Worker API
All `GET`, JSON, public. `from`/`to` are unix seconds (`from` inclusive, `to` exclusive, default: everything up to now).

| Route | Returns |
|---|---|
| `/summary` | `{count, backfillDone, lastSync, firstTs, playcount, registered, spotify}`; `playcount`/`registered` are always `null` now (they came from Last.fm); `spotify` says whether the Worker is signed in |
| `/recent?limit=50` | `{nowPlaying, tracks:[{ts, artist, track, album, image}]}`: stored plays, plus `nowPlaying` live from Spotify (`null` when nothing plays or Spotify fails) |
| `/spotify/login`, `/spotify/callback` | Spotify sign-in for the Worker (PKCE). The first account is pinned (`meta.spotify_user`); a different one is refused |
| `/top?type=artists\|tracks\|albums&from=&to=&limit=50[&new=1]` | `{items:[{artist, track?, album?, plays, image}]}`; `new=1` keeps only what was first played in the period |
| `/trends?bucket=day\|week\|month&from=&to=` | `{plays, artists, songs, newArtists, newSongs, start, buckets:[{key, plays, artists, songs, newArtists, newSongs}], clock}`; `clock[weekday][hour]`, weekday 0 = Sunday; `artists`/`songs` count different ones, `new…` those first played there (counted from `start`, the first play of all); a song is artist + title |
| `/recap?year=2026` | `{year, from, to, start, plays, artists, songs, daysPlayed, newArtistCount, newSongCount, biggestDay:{date, plays, song}, streak:{days, from, to}, months:[{key, plays}], topArtists, topSongs, topAlbums, newArtists}`; the year and its days are local (`TZ_NAME`). Only up to `plays` when nothing was played. The `new…` counts are `null` and the list empty for the year the history starts in. Kept for 6 hours, since it reads the year about a dozen times. Plays without an album (the 1 to 7 December 2026 import) count for the album the same song was last stored with; `/top` leaves them out, so its album counts can be a little lower |
| `/counts` | `{songs:[[artist, track, plays]], since:[…]}`: every song's play count. `songs` is counted once a day (it reads the whole history), `since` holds the plays after that; add the two up. Needle's song lists use it |

`/top`, `/trends`, `/recap` and `/counts` are cacheable for 60 s.

## How the sync works
The cron (`*/2 * * * *`) calls `sync()`: one recently-played request, and only plays newer than the newest stored row go in. Older rows came from Last.fm with start times, and Spotify logs a play about when it ends, so the same play would get a different timestamp.

Each row stores the first artist (like Spotify's own Last.fm scrobbler), the album, and the ~300 px cover. `ts` is Spotify's `played_at`.

`meta` holds `count`, `backfill_done` (always 1 now), `last_sync`, and the Spotify login: `spotify_refresh`, `spotify_access`, `spotify_expires`, `spotify_user`. The refresh token expires 6 months after sign-in; the Worker then stops syncing and `/summary` shows `spotify: false`. Sign in again at `/spotify/login`.

Each row also stores `lt`, the play time shifted to wall-clock time in `TZ_NAME`. SQLite has no time zones, so day buckets and the listening clock use `lt`; range filters use the real `ts`.

## Setup / deploy
1. `npm install`. In a shell without nvm there is no `npx`; use `./node_modules/.bin/wrangler`.
2. Database (once): `wrangler d1 create lastfm-stats`, put the id in `worker/wrangler.jsonc`, then `wrangler d1 execute lastfm-stats --remote --file worker/schema.sql --config worker/wrangler.jsonc`.
3. Spotify: in luna's Spotify developer app (the one Needle uses) add the redirect URI `https://lastfm-stats.luna-stats.workers.dev/spotify/callback`. Then `wrangler secret put SPOTIFY_CLIENT_ID --config worker/wrangler.jsonc`, `npm run deploy`, and open `/spotify/login` on the Worker once.
4. Phone site: push to GitHub with Pages on (branch `main`, root). Open it in Safari, Share → Add to Home Screen.
5. Desktop app: `cmake -S desktop -B desktop/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX=$HOME/.local`, then `cmake --build desktop/build` and `cmake --install desktop/build`. This installs `~/.local/bin/lastfm-stats`, a launcher entry and the icon.

Live: Worker https://lastfm-stats.luna-stats.workers.dev (the account's workers.dev subdomain was `kzn-intranet` until 2026-12-22), site https://landofif.github.io/stats/, repo `landofif/stats` (local folder `~/lastfm-stats`).

Local preview of the site: the `stats-site` entry in `~/.claude/launch.json`.

## Gotchas
- SQLite needs `WHERE true` in `INSERT … SELECT … ON CONFLICT` (see `setMeta`), or it reads ON CONFLICT as a join clause.
- Cloudflare free plan limits shape the sync: 10 ms CPU and 50 D1 queries per run (hence one JSON-parameter insert per run), and 100,000 D1 row writes per day. A history larger than that pauses when the limit is hit and continues the next day; nothing is lost.
- D1's free plan also stops every read after 5 million rows in a UTC day; the site, the widget and Needle then show `D1_ERROR … daily row read limit` until midnight UTC, and the sync stops too (more than 50 songs meanwhile are lost; fill the gap from an export). It happened on 2026-12-23: the importer's duplicate check read the whole table for each of 269 plays (about 6 million rows), on top of heavy Trends use. It happened again on 2026-12-29: the "new artists" list asked "played before?" once per play, and each answer can read all plays of that artist, so a year cost 18 million rows. To keep reads down: never scan `scrobbles` per row; group first, then ask once per artist or song; "first heard" goes through the index `scrobbles_song` (with `INDEXED BY`, so a missing index is an error and not a scan); answers for periods over 60 days are kept in the table `cache` for 30 minutes (`worker/src/cache.js`), so those can lag that long. The cron creates both on an older database. To see what reads most: `wrangler d1 insights lastfm-stats --sort-by=reads --sort-type=sum --timePeriod=1d --config worker/wrangler.jsonc`.
- Changing `TZ_NAME` does not rewrite `lt` for rows already stored.
- Spotify's recently-played only lists plays of 30 s or more, and only the last 50.
- Old Last.fm rows and new Spotify rows of the same album can carry different cover URLs; top lists pick the most played one.
- Qt logs to the journal when not started from a terminal. To see QML warnings: `QT_FORCE_STDERR_LOGGING=1 lastfm-stats`.
- Track and artist names are untrusted text: the site builds DOM nodes (no `innerHTML`), and QML `Text` showing them sets `textFormat: Text.PlainText`.

## Tests
`npm test`: `time.test.js`, `sync.test.js`, `spotify.test.js`, `stats.test.js`, `import.test.js`, `reads.test.js`, `recap.test.js` (unit, on a fake Spotify and SQLite) and `worker.test.js` (integration: the real handlers, sign-in, scheduled sync, then every route). `trends.test.js` covers the site's Trends helpers; the apps have no other automated tests.
