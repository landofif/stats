import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { toRow, rowsFrom, toSql } from '../tools/import-spotify-history.js';

const extended = (ts, track, ms = 200_000, extra = {}) => ({
  ts, ms_played: ms, master_metadata_track_name: track, master_metadata_album_artist_name: 'Radiohead',
  master_metadata_album_album_name: 'A Moon Shaped Pool', ...extra,
});

test('both export formats become rows; podcasts and short plays are dropped', () => {
  assert.deepEqual(toRow(extended('2026-12-03T18:00:05Z', 'Identikit')),
    { ts: Date.parse('2026-12-03T18:00:05Z') / 1000, artist: 'Radiohead', track: 'Identikit', album: 'A Moon Shaped Pool', image: '' });
  assert.deepEqual(toRow({ endTime: '2026-12-03 18:00', artistName: 'Radiohead', trackName: 'Identikit', msPlayed: 60_000 }),
    { ts: Date.parse('2026-12-03T18:00:00Z') / 1000, artist: 'Radiohead', track: 'Identikit', album: '', image: '' });
  assert.equal(toRow(extended('2026-12-03T18:00:05Z', 'Skipped', 5_000)), null);
  assert.equal(toRow({ ts: '2026-12-03T18:00:05Z', ms_played: 900_000, master_metadata_track_name: null, episode_name: 'A podcast' }), null);
});

test('only the asked range is kept, oldest first', () => {
  const rows = rowsFrom([
    extended('2026-12-05T10:00:00Z', 'C'), extended('2026-11-30T10:00:00Z', 'Before'),
    extended('2026-12-02T10:00:00Z', 'A'), extended('2026-12-09T10:00:00Z', 'After'),
  ], { from: Date.parse('2026-12-01T11:12:00Z') / 1000, to: Date.parse('2026-12-08T00:00:00Z') / 1000 });
  assert.deepEqual(rows.map((r) => r.track), ['A', 'C']);
});

test('the SQL adds the gap, skips plays the Worker already has, and fixes the count', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'));
  const at = (iso) => Date.parse(iso) / 1000;
  // Already copied by the Worker, 40 s off from the export's time for the same play.
  db.prepare('INSERT INTO scrobbles VALUES (?, ?, ?, ?, ?, ?)').run(at('2026-12-07T20:00:40Z'), 0, 'Radiohead', 'Daydreaming', 'A Moon Shaped Pool', 'img');
  const rows = rowsFrom([
    extended('2026-12-02T10:00:00Z', "It's"), extended('2026-12-07T20:00:00Z', 'Daydreaming'),
  ], { from: 0 });
  db.exec(toSql(rows, 'Europe/Zurich'));
  const all = db.prepare('SELECT track, lt - ts AS off FROM scrobbles ORDER BY ts').all().map((r) => ({ ...r }));
  assert.deepEqual(all.map((r) => r.track), ["It's", 'Daydreaming']);
  assert.equal(all[0].off, 3600, 'local time in winter');
  assert.equal(db.prepare("SELECT value FROM meta WHERE key = 'count'").get().value, 2);
});

test('the duplicate check looks up nearby plays only, never the whole history per row', () => {
  // D1 bills every row read: a full scan per imported play used up the free daily limit (2026-12-23).
  const db = new DatabaseSync(':memory:');
  db.exec(readFileSync(new URL('../worker/schema.sql', import.meta.url), 'utf8'));
  const [insert] = toSql(rowsFrom([extended('2026-12-02T10:00:00Z', 'A')]), 'Europe/Zurich').split(';\n');
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${insert}`).all().map((r) => r.detail);
  assert.ok(plan.some((d) => /^SEARCH s USING .*ts>\? AND ts<\?\)/.test(d)), plan.join('\n'));
});
