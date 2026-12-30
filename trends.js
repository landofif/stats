// The parts of Trends that need no page: a month's or week's dates and the listening profile.
// Ported from Needle's qml/trends.js; change both together.
const Trends = (() => {
  const pad = (n) => String(n).padStart(2, '0');

  // The first local day of a bucket key ("2026-03", or a week's Monday "2026-03-02").
  function startOf(key) {
    const [year, month, day = 1] = key.split('-').map(Number);
    return new Date(year, month - 1, day);
  }

  // The bucket `by` months or weeks after `key` (before it when negative).
  function step(key, bucket, by) {
    const d = startOf(key);
    if (bucket === 'month') d.setMonth(d.getMonth() + by);
    else d.setDate(d.getDate() + by * 7);
    const month = `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
    return bucket === 'month' ? month : `${month}-${pad(d.getDate())}`;
  }

  // A month or week as { from, to, days }, local midnights like the other periods.
  function rangeOf(key, bucket) {
    const from = startOf(key);
    const to = startOf(step(key, bucket, 1));
    return { from: Math.floor(from / 1000), to: Math.floor(to / 1000), days: Math.round((to - from) / 864e5) };
  }

  // Months and weeks open; a day has nothing finer to show.
  const canOpen = (bucket) => bucket === 'month' || bucket === 'week';

  // Rows { label, value, note, fraction? (for a meter) } from a /trends answer (clock[0] is
  // Sunday) and the period's top artists. `countNew` is false when the period holds the start
  // of the history, where every artist is "new".
  function profile(data, topArtists, countNew) {
    const { plays, clock } = data;
    if (!plays) return [];
    const sum = (list) => list.reduce((a, b) => a + b, 0);
    const hours = (test) => sum(clock.map((row) => sum(row.filter((_, hour) => test(hour)))));
    const byDay = clock.map(sum);
    const busiest = byDay.indexOf(Math.max(...byDay));
    const percent = (part, whole) => `${Math.round((part / whole) * 100)}%`;
    const share = (label, part, whole, note) => ({ label, value: percent(part, whole), fraction: part / whole, note });

    const rows = [
      share('Late night', hours((x) => x < 6 || x >= 22), plays, 'of plays between 22:00 and 06:00'),
      share('Mornings', hours((x) => x >= 6 && x < 12), plays, 'of plays between 06:00 and 12:00'),
      share('Weekends', byDay[0] + byDay[6], plays, 'of plays on Saturday and Sunday (even days would be 29%)'),
      { label: 'Busiest day', note: `${percent(byDay[busiest], plays)} of plays`,
        value: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][busiest] },
    ];
    if (data.songs) {
      rows.push({ label: 'Replays', value: (plays / data.songs).toFixed(1),
        note: `plays per song, ${data.songs.toLocaleString('en')} different songs` });
    }
    if (topArtists?.length) {
      rows.push(share('Top 5 artists', sum(topArtists.slice(0, 5).map((a) => a.plays)), plays, 'of plays went to your 5 most played artists'));
    }
    if (countNew && data.artists) {
      rows.push(share('Discovery', data.newArtists, data.artists, 'of the artists you played were new to you'));
    }
    return rows;
  }

  return { startOf, step, rangeOf, canOpen, profile };
})();
