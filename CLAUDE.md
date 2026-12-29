# lastfm-stats

Personal listening stats: a Cloudflare Worker with the play history, a phone site and a Qt desktop app. The stats also appear as a page in Needle (`~/projects/needle`). Read `docs/index.md` first.

- `worker/` copies plays from Spotify's recently-played list into D1 every 2 minutes and serves the stats as JSON. History up to 2026-12-01 came from Last.fm, which needs Pro for API reads since then. The apps only talk to the Worker.
- The phone site (`index.html`, `app.js`, `style.css`) is served by GitHub Pages from the repo root.
- `desktop/` is the Qt 6 / QML app. Its helpers in `qml/Api.qml` mirror `app.js`: change both sides together. The site's colours (`style.css`) follow the "a slice of life" album cover, no longer Needle's `qml/Theme.qml`; the desktop app keeps the older look for now.
- Tests: `npm test` (Node's built-in runner; D1 is faked with `node:sqlite`). Fixtures are made up.
- The repo is public: the Spotify Client ID is a Worker secret, and Spotify tokens live in D1 `meta`. Never put them in a file.
- `tools/import-spotify-history.js` fills gaps from Spotify's data export (SQL for `wrangler d1 execute`).
- Tied to Needle: when a change here also makes sense there (look, Stats page, Worker API), carry it over in the same piece of work, or say why not. A Worker API or address change always needs a check of Needle's `qml/StatsApi.qml`.
