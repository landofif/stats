// Phone site. Only talks to the Worker, which has the scrobble history.
const API = 'https://lastfm-stats.luna-stats.workers.dev';

const PERIODS = [
  { id: '7d', label: '7 days', days: 7 },
  { id: '30d', label: '30 days', days: 30 },
  { id: '90d', label: '3 months', days: 90 },
  { id: '180d', label: '6 months', days: 180 },
  { id: '365d', label: '12 months', days: 365 },
  { id: 'all', label: 'All time' },
  { id: 'custom', label: 'Custom' },
];
const TYPES = [['artists', 'Artists'], ['tracks', 'Tracks'], ['albums', 'Albums']];
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const state = { view: 'recent', type: 'artists', period: '30d', from: '', to: '' };
try { Object.assign(state, JSON.parse(localStorage.getItem('stats-state'))); } catch {}
const save = () => { try { localStorage.setItem('stats-state', JSON.stringify(state)); } catch {} };

const $ = (sel) => document.querySelector(sel);
const num = (n) => n.toLocaleString('en');
const sec = (date) => Math.floor(date / 1000);

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (value != null && value !== false) el.setAttribute(key, value);
  }
  el.append(...kids.flat().filter((kid) => kid != null && kid !== false));
  return el;
}

// ---- data ----
const cache = new Map();
const pending = new Map();
let drawId = 0;

// The answer to `path`, asked for once however many wait for it, and kept in `cache`.
function get(path) {
  if (!pending.has(path)) {
    pending.set(path, (async () => {
      const res = await fetch(API + path);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? res.status);
      cache.set(path, { data, at: Date.now() });
      return data;
    })().finally(() => pending.delete(path)));
  }
  return pending.get(path);
}
const isFresh = (hit) => hit && Date.now() - hit.at < 60e3;

// One part of a page that has its own request: draw(data) returns what goes into `el`. If it
// fails, the rest of the page stays.
async function part(path, el, draw) {
  const hit = cache.get(path);
  el.replaceChildren(...(hit ? draw(hit.data) : [h('p', { class: 'wait' }, 'Loading…')]));
  if (isFresh(hit)) return;
  try {
    el.replaceChildren(...draw(await get(path)));
  } catch (err) {
    if (!hit) {
      el.replaceChildren(h('p', { class: 'wait error' }, `Could not load: ${err.message}`),
        h('button', { class: 'retry', onclick: () => part(path, el, draw) }, 'Try again'));
    }
  }
}

// Draws cached data at once, then refreshes it if it is `live` or over a minute old.
async function load(path, draw, live = false) {
  const id = ++drawId;
  const hit = cache.get(path);
  // New content fades in; a background refresh of what is already shown does not.
  $('#content').classList.add('enter');
  if (hit) draw(hit.data);
  else $('#content').replaceChildren(h('p', { class: 'hint' }, 'Loading…'));
  if (!live && isFresh(hit)) return;
  try {
    const data = await get(path);
    if (id !== drawId) return;
    if (hit) $('#content').classList.remove('enter');
    draw(data);
  } catch (err) {
    if (id === drawId && !hit) {
      $('#content').replaceChildren(h('p', { class: 'hint error' }, `Could not load: ${err.message}`),
        h('button', { class: 'retry', onclick: () => load(path, draw, live) }, 'Try again'));
    }
  }
}

// The chosen period as { from, to, days }. Presets start at local midnight, so a
// "7 days" chart has exactly 7 bars; `to` is left out so the URL stays cacheable.
function range() {
  const period = PERIODS.find((p) => p.id === state.period);
  const now = new Date();
  if (period.days) {
    return { from: sec(new Date(now.getFullYear(), now.getMonth(), now.getDate() - period.days + 1)), days: period.days };
  }
  if (period.id === 'custom') {
    if (!state.from || !state.to || state.from > state.to) return null;
    const from = new Date(`${state.from}T00:00`);
    const to = new Date(`${state.to}T00:00`);
    to.setDate(to.getDate() + 1);
    return { from: sec(from), to: sec(to), days: Math.round((to - from) / 864e5) };
  }
  return { from: 0, days: 0 };
}

const bucketFor = (days) => (days === 0 || days > 366 ? 'month' : days > 31 ? 'week' : 'day');
const query = (r) => `from=${r.from}${r.to ? `&to=${r.to}` : ''}`;

// ---- controls ----
function pressable(items, current, pick) {
  return items.map(([id, label]) => h('button', {
    'aria-pressed': String(id === current),
    onclick: () => { pick(id); save(); show(); },
  }, label));
}

function periodControls() {
  const chips = h('div', { class: 'chips' },
    pressable(PERIODS.map((p) => [p.id, p.label]), state.period, (id) => { state.period = id; }));
  if (state.period !== 'custom') return [chips];
  const input = (key) => h('input', {
    type: 'date', value: state[key], 'aria-label': key === 'from' ? 'From' : 'To',
    onchange: (e) => { state[key] = e.target.value; save(); show(); },
  });
  return [chips, h('div', { class: 'dates' }, input('from'), '–', input('to'))];
}

// ---- views ----
function art(src) {
  return src ? h('img', { class: 'art', src, alt: '', loading: 'lazy' }) : h('div', { class: 'art' });
}

function showRecent() {
  $('#controls').replaceChildren();
  load('/recent?limit=100', ({ nowPlaying, tracks }) => {
    const out = [];
    if (nowPlaying) {
      out.push(h('div', { class: 'card playing' }, art(nowPlaying.image), h('div', { class: 'text' },
        h('div', { class: 'label' }, h('span', { class: 'eq' }, h('i'), h('i'), h('i')), 'Now playing'),
        h('div', { class: 'name' }, nowPlaying.track),
        h('div', { class: 'sub' }, nowPlaying.artist))));
    }
    const today = new Date().toDateString();
    const yesterday = new Date(Date.now() - 864e5).toDateString();
    let day = '';
    let rows;
    for (const t of tracks) {
      const date = new Date(t.ts * 1000);
      if (date.toDateString() !== day) {
        day = date.toDateString();
        const title = day === today ? 'Today' : day === yesterday ? 'Yesterday'
          : date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
        rows = h('div', { class: 'rows' });
        out.push(h('h2', {}, title), rows);
      }
      rows.append(h('div', { class: 'row' }, art(t.image),
        h('div', { class: 'text' }, h('div', { class: 'name' }, t.track),
          h('div', { class: 'sub' }, t.album ? `${t.artist} · ${t.album}` : t.artist)),
        h('div', { class: 'side' }, date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }))));
    }
    if (!out.length) out.push(h('p', { class: 'hint' }, 'No scrobbles yet.'));
    $('#content').replaceChildren(...out);
  }, true);
}

// A ranked list; number one is the hero.
function topRows(items) {
  return h('div', { class: 'rows top' }, items.map((item, i) => h('div', { class: 'row' },
    h('div', { class: 'rank' }, String(i + 1)),
    art(item.image),
    h('div', { class: 'text' },
      h('div', { class: 'name' }, item.track ?? item.album ?? item.artist),
      (item.track ?? item.album) != null && h('div', { class: 'sub' }, item.artist),
      h('div', { class: 'meter' }, h('span', { style: `width:${(item.plays / items[0].plays) * 100}%` }))),
    h('div', { class: 'side' }, num(item.plays)))));
}

function showTop() {
  $('#controls').replaceChildren(
    h('div', { class: 'segments' }, pressable(TYPES, state.type, (id) => { state.type = id; })),
    ...periodControls());
  const r = range();
  if (!r) return $('#content').replaceChildren(h('p', { class: 'hint' }, 'Pick a start and an end date.'));
  load(`/top?type=${state.type}&limit=100&${query(r)}`, ({ items }) => {
    if (!items.length) return $('#content').replaceChildren(h('p', { class: 'hint' }, 'Nothing in this period.'));
    $('#content').replaceChildren(topRows(items));
  });
}

function bucketLabel(key, bucket) {
  const date = new Date(`${key.length === 7 ? `${key}-01` : key}T00:00`);
  if (bucket === 'month') return date.toLocaleDateString('en-GB', { month: 'short', year: 'numeric' });
  const day = date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  return bucket === 'week' ? `Week of ${day.replace(/^\w+,? /, '')}` : day;
}

// Hover, focus or tap on a mark writes its value to the caption above the chart. With `open`,
// the mark also opens: at once, or with `aim` (bars too thin for a finger) a first tap only
// picks it, and a second tap or the caption's button opens it.
function marks(caption, idle, aim = false) {
  let picked;
  let tapped;
  let pointer;
  caption.replaceChildren(idle);
  return (text, value, open) => {
    const pick = (e) => {
      if (e.pointerType) pointer = e.pointerType;
      picked?.setAttribute('aria-pressed', 'false');
      picked = e.currentTarget;
      picked.setAttribute('aria-pressed', 'true');
      caption.replaceChildren(h('span', {}, `${text}: `, h('b', {}, value)),
        ...(open && aim ? [h('button', { class: 'open', onclick: open }, 'Open')] : []));
    };
    const click = (e) => {
      // Enter on a focused bar has no pointer (detail 0) and is exact, like a mouse.
      const exact = !aim || pointer === 'mouse' || e.detail === 0 || tapped === e.currentTarget;
      tapped = e.currentTarget;
      pick(e);
      if (open && exact) open();
    };
    return { 'aria-label': `${text}: ${value}`, 'aria-pressed': 'false', onpointerenter: pick, onfocus: pick, onclick: click };
  };
}

// The month or week opened from a chart, as { key, bucket }, or null. It lives in the browser
// history, so the phone's back swipe closes it.
let opened = history.state?.opened ?? null;
let overviewScroll = 0;

function openPeriod(key, bucket) {
  const next = { key, bucket };
  if (opened) history.replaceState({ opened: next }, '');
  else {
    overviewScroll = $('#content').scrollTop;
    history.pushState({ opened: next }, '');
  }
  opened = next;
  show();
}

function forgetPeriod() {
  if (opened) history.replaceState(null, '');
  opened = null;
  overviewScroll = 0;
}

window.addEventListener('popstate', (e) => {
  const next = e.state?.opened ?? null;
  if (!next && !opened) return;
  opened = next;
  if (next) state.view = 'trends';
  show();
  if (!next) $('#content').scrollTop = overviewScroll;
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && opened && state.view === 'trends') history.back();
});

function periodHeader({ key, bucket }) {
  const icon = (d) => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.append(document.createElementNS('http://www.w3.org/2000/svg', 'path'));
    svg.firstChild.setAttribute('d', d);
    return svg;
  };
  const button = (label, d, onclick, attrs = {}) => h('button', { 'aria-label': label, title: label, onclick, ...attrs }, icon(d));
  const go = (by) => () => openPeriod(Trends.step(key, bucket, by), bucket);
  return h('div', { class: 'opened' },
    button('Back to Trends', 'M19 12H5M11 6l-6 6 6 6', () => history.back()),
    h('h2', {}, bucketLabel(key, bucket)),
    button(`The ${bucket} before`, 'M15 6l-6 6 6 6', go(-1), { id: 'before' }),
    // Not past today.
    button(`The ${bucket} after`, 'M9 6l6 6-6 6', go(1), { disabled: Trends.startOf(Trends.step(key, bucket, 1)) > new Date() }));
}

// Bars over time, the highest one lit with its number on top. `fresh` (optional) gives the part
// of a bar drawn in the accent at its foot; the rest is then a quiet grey.
function barChart(title, buckets, bucket, { value, words, idle, fresh }, ...below) {
  const max = Math.max(1, ...buckets.map(value));
  const best = buckets.findIndex((b) => value(b) === max);
  const caption = h('p', { class: 'caption' });
  const bar = marks(caption, idle(max), bucket === 'week');
  return h('div', { class: 'card' }, h('h2', {}, title), caption,
    h('div', { class: 'bars lit' }, buckets.map((b, i) => {
      const n = value(b);
      const open = Trends.canOpen(bucket) ? () => openPeriod(b.key, bucket) : undefined;
      const height = (part) => `height:${(part / max) * 100}%`;
      return h('button', { ...bar(bucketLabel(b.key, bucket), words(b), open), class: i === best ? 'best' : null },
        // Shifted by its place in the chart, so the number stays inside at both ends.
        i === best && h('em', { style: `bottom:100%;transform:translateX(-${((i + 0.5) / buckets.length) * 100}%)` }, num(n)),
        fresh && n > fresh(b) && h('span', { class: 'rest', style: height(n - fresh(b)) }),
        (!fresh || fresh(b) > 0) && h('span', { style: height(fresh ? fresh(b) : n) }));
    })),
    h('div', { class: 'axis' }, h('span', {}, bucketLabel(buckets[0].key, bucket)),
      h('span', {}, bucketLabel(buckets.at(-1).key, bucket))),
    ...below);
}

function clockCard(clock, peak) {
  const hourText = (hour) => `${String(hour).padStart(2, '0')}:00`;
  const max = Math.max(...clock.flat());
  const caption = h('p', { class: 'caption' });
  const cell = marks(caption, `Busiest hour: ${hourText(peak)}`);
  const grid = h('div', { class: 'clock' });
  let ringed = false;
  for (const dow of [1, 2, 3, 4, 5, 6, 0]) {
    grid.append(h('div', { class: 'day' }, DAYS[dow]), ...clock[dow].map((n, hour) => {
      const best = !ringed && n === max;
      ringed ||= best;
      return h('button', {
        ...cell(`${DAYS[dow]} ${hourText(hour)}`, num(n)),
        class: best ? 'best' : null,
        // One hue, light to dark; empty hours keep the neutral cell colour.
        style: n ? `background: color-mix(in oklab, var(--accent) ${Math.round(15 + 85 * (n / max))}%, var(--surface-2))` : null,
      });
    }));
  }
  grid.append(h('div', {}), ...['00', '06', '12', '18'].map((t) => h('div', { class: 'hour' }, t)));
  return h('div', { class: 'card' }, h('h2', {}, 'When you listen'), caption, grid);
}

const profileRows = (rows) => rows.map((row) => h('div', { class: 'trait' },
  h('div', { class: 'label' }, row.label),
  h('div', { class: 'value' }, row.value),
  row.fraction != null && h('div', { class: 'meter' }, h('span', { style: `width:${Math.min(1, row.fraction) * 100}%` })),
  h('div', { class: 'note' }, row.note)));

// Trends of the chosen period, or of the month or week opened from it, which also lists its
// top artists, songs and albums and the artists first heard in it.
function showTrends() {
  $('#controls').replaceChildren(...(opened ? [periodHeader(opened)] : periodControls()));
  const r = opened ? Trends.rangeOf(opened.key, opened.bucket) : range();
  if (!r) return $('#content').replaceChildren(h('p', { class: 'hint' }, 'Pick a start and an end date.'));
  const bucket = bucketFor(r.days);
  const unit = opened?.bucket;
  const topPath = (type, limit, extra = '') => `/top?type=${type}&limit=${limit}&${query(r)}${extra}`;
  // For a chosen period the same request as Top's, so going between the two costs no database reads.
  const artistsPath = topPath('artists', opened ? 5 : 100);

  load(`/trends?bucket=${bucket}&${query(r)}`, (data) => {
    const { plays, buckets, clock, start } = data;
    // "New" counts from the first play of all, so a period that holds it has nothing to compare with.
    const holdsStart = r.from <= start;
    if (opened) $('#before').disabled = holdsStart;
    if (!plays) return $('#content').replaceChildren(h('p', { class: 'hint' }, 'Nothing in this period.'));

    // All time has no fixed length: count from the first bucket to today. A month or week that
    // is still going counts up to today.
    const until = Math.min(r.to ? r.to * 1000 : Infinity, Date.now());
    const days = Math.max(1, Math.ceil((until - (r.from ? r.from * 1000 : Trends.startOf(buckets[0].key))) / 864e5 - 0.05)); // a clock change is no extra day
    const byHour = Array.from({ length: 24 }, (_, hour) => clock.reduce((sum, row) => sum + row[hour], 0));
    const peak = byHour.indexOf(Math.max(...byHour));
    const tile = (value, label) => h('div', { class: 'tile' }, h('div', { class: 'value' }, value), h('div', { class: 'label' }, label));

    const list = (title, path, empty = 'Nothing here.') => {
      const el = h('div', { class: 'part' });
      part(path, el, ({ items }) => (items.length ? [topRows(items.slice(0, 5))] : [h('p', { class: 'wait' }, empty)]));
      return [h('h2', {}, title), el];
    };
    const lists = !opened ? [] : [
      ...list('Top artists', artistsPath),
      ...list('Top songs', topPath('tracks', 5)),
      ...list('Top albums', topPath('albums', 5)),
      ...(holdsStart ? [h('h2', {}, 'New to you'), h('p', { class: 'wait' }, 'Your history starts here, so everyone is new.')]
        : list('New to you', topPath('artists', 5, '&new=1'), `No new artists this ${unit}.`)),
    ];

    // The profile shows at once; the top artists' share joins it when that answer is in.
    const profile = h('div');
    const drawProfile = (items) => profile.replaceChildren(...profileRows(Trends.profile(data, items, !holdsStart)));
    drawProfile(cache.get(artistsPath)?.data.items);
    if (!isFresh(cache.get(artistsPath))) get(artistsPath).then(({ items }) => drawProfile(items), () => {});

    const swatch = (label, quiet) => h('span', {}, h('i', { class: quiet ? 'rest' : null }), label);
    $('#content').replaceChildren(
      h('div', { class: 'tiles' }, tile(num(plays), 'Plays'),
        tile((plays / days).toFixed(1), 'Per day'), tile(`${String(peak).padStart(2, '0')}:00`, 'Peak hour'),
        tile(num(data.artists), 'Artists'), !holdsStart && tile(num(data.newArtists), 'New artists'), tile(num(data.songs), 'Songs')),
      barChart(`Plays per ${bucket}`, buckets, bucket, {
        value: (b) => b.plays,
        words: (b) => num(b.plays),
        // One line on a phone, so the bars don't move when a value replaces it.
        idle: (max) => (Trends.canOpen(bucket) ? `Tap a ${bucket} to open it` : `Most in one ${bucket}: ${num(max)}`),
      }),
      ...lists,
      barChart(`Artists per ${bucket}`, buckets, bucket, {
        value: (b) => b.artists,
        fresh: (b) => b.newArtists,
        words: (b) => `${count(b.artists, 'artist')}, ${num(b.newArtists)} new`,
        idle: () => 'Different artists you played',
      },
      h('div', { class: 'legend' }, swatch('New to you'), swatch('Heard before', true)),
      holdsStart && h('p', { class: 'note' }, `Your history starts ${new Date(start * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}, so everything in its first ${bucket} counts as new.`)),
      h('div', { class: 'card' }, h('h2', {}, 'Listening profile'), profile),
      clockCard(clock, peak));
  });
}

// The year to look back on: in January that is still the one that just ended.
function recapYear(now = new Date()) {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
}

const count = (n, one) => `${num(n)} ${one}${n === 1 ? '' : 's'}`;
const localDay = (date) => new Date(`${date}T00:00`);
const shortDay = (date) => localDay(date).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });

function showRecap() {
  const year = state.year ?? recapYear();
  $('#controls').replaceChildren();
  load(`/recap?year=${year}`, (r) => {
    // One chip per year with plays, newest first.
    const first = r.start ? new Date(r.start * 1000).getFullYear() : year;
    const years = Array.from({ length: Math.max(1, new Date().getFullYear() - first + 1) }, (_, i) => first + i).reverse();
    $('#controls').replaceChildren(...(years.length > 1 ? [h('div', { class: 'chips' },
      pressable(years.map((y) => [y, String(y)]), year, (y) => { state.year = y === recapYear() ? undefined : y; }))] : []));
    if (!r.plays) return $('#content').replaceChildren(h('p', { class: 'hint' }, `Nothing played in ${year}.`));

    const running = r.to * 1000 > Date.now();
    const { biggestDay: big, streak } = r;
    const going = running && Date.now() - localDay(streak.to) < 2 * 864e5;
    const fact = (title, value, ...note) => h('div', { class: 'card fact' }, h('h2', {}, title),
      h('div', { class: 'value' }, value), h('div', { class: 'sub' }, ...note));

    const max = Math.max(...r.months.map((m) => m.plays));
    const best = r.months.find((m) => m.plays === max);
    const caption = h('p', { class: 'caption' });
    const bar = marks(caption, `Most in ${localDay(`${best.key}-01`).toLocaleDateString('en-GB', { month: 'long' })}: ${num(max)}`);

    $('#content').replaceChildren(...[
      h('div', { class: 'card year' },
        h('div', { class: 'label' }, running ? `Your ${year} so far` : `Your ${year}`),
        h('div', { class: 'value' }, count(r.plays, 'play')),
        h('div', { class: 'sub' }, `${count(r.artists, 'artist')} and ${count(r.songs, 'song')} on ${count(r.daysPlayed, 'day')}`)),
      h('h2', {}, 'Top artists'), topRows(r.topArtists),
      h('h2', {}, 'Top songs'), topRows(r.topSongs),
      r.topAlbums.length > 0 && h('h2', {}, 'Top albums'), r.topAlbums.length > 0 && topRows(r.topAlbums),
      h('div', { class: 'facts' },
        fact('Biggest day', shortDay(big.date), `${count(big.plays, 'play')}, most of all `, h('b', {}, big.song.track),
          ` by ${big.song.artist} (${num(big.song.plays)})`),
        fact('Longest streak', count(streak.days, 'day'),
          going ? `Music every day since ${shortDay(streak.from)}, still going`
            : streak.days === 1 ? shortDay(streak.from) : `Music every day from ${shortDay(streak.from)} to ${shortDay(streak.to)}`)),
      ...(r.newArtists.length ? [
        h('h2', {}, 'New discoveries'),
        h('p', { class: 'found' }, `${count(r.newArtistCount, 'artist')} and ${count(r.newSongCount, 'song')} you had not played before ${year}`),
        topRows(r.newArtists)] : []),
      h('div', { class: 'card months' }, h('h2', {}, 'Plays per month'), caption,
        h('div', { class: 'bars' }, r.months.map((m) => h('button', bar(bucketLabel(m.key, 'month'), num(m.plays)),
          h('span', { style: `height:${(m.plays / max) * 100}%` })))),
        h('div', { class: 'axis' }, h('span', {}, bucketLabel(r.months[0].key, 'month')),
          h('span', {}, bucketLabel(r.months.at(-1).key, 'month')))),
    ].filter(Boolean));
  });
}

// ---- shell ----
const VIEWS = { recent: showRecent, top: showTop, trends: showTrends, recap: showRecap };

function show() {
  if (!VIEWS[state.view]) state.view = 'recent';
  for (const tab of document.querySelectorAll('#tabs button')) {
    tab.setAttribute('aria-pressed', String(tab.dataset.view === state.view));
  }
  $('#content').scrollTop = 0;
  VIEWS[state.view]();
  // The period row scrolls sideways; keep the chosen one on screen.
  $('.chips [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

async function showSync() {
  try {
    const s = await (await fetch(`${API}/summary`)).json();
    $('#sync').textContent = s.backfillDone ? `${num(s.count)} scrobbles`
      : s.playcount ? `Importing ${num(s.count)} of ${num(s.playcount)}`
      : s.count ? `Importing… ${num(s.count)}` : 'Waiting for the first sync';
  } catch {}
}

for (const tab of document.querySelectorAll('#tabs button')) {
  tab.addEventListener('click', () => { forgetPeriod(); state.view = tab.dataset.view; save(); show(); });
}
// Reopening the home-screen app refreshes what is on screen.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  show();
  showSync();
});
show();
showSync();
