// This week (medium and up): top artist and top song this week, plays this week and a bar per day.
// Small: the listening streak, with the last 4 weeks as dots. Data from the stats Worker.
// The look follows the "a slice of life" album cover: a soft sky, a pale moon that holds the cover, a thin gold orbit.
const API = "https://lastfm-stats.kzn-intranet.workers.dev";
const FULL = { maxWidth: "infinity", maxHeight: "infinity" };
const LEFT = { textAlign: "leading", maxWidth: "infinity", frameAlign: "leading" };
const SKY = { light: "#7FA6EC", dark: "#16224A" }, HAZE = { light: "#C4E7F7", dark: "#26366A" }, GLOW = { light: "#FCE6EE", dark: "#3A3264" };
const ink = { light: "#10224E", dark: "#F4F7FF" }, gray = { light: "#10224EB8", dark: "#F4F7FFB8" }, muted = { light: "#10224E9E", dark: "#F4F7FF8C" };
const ARC = { light: "#B88A00", dark: "#F5D86A" }, MOON = { light: "#FFFFFF", dark: "#E9EEFF" }, BAR = { light: "#2F55B0", dark: "#C2D5FF" };
const t = (s, font, weight, o = {}) => Text(String(s), { font, weight, color: ink, lineLimit: 1, ...o });
const second = (s, font = 15, o = {}) => t(s, font, "regular", { color: gray, ...o });
const okImage = u => (/^https:\/\/(i\.scdn\.co|lastfm\.freetls\.fastly\.net)\//.test(u || "") ? u : "");

// from start.js, as they are
const DAY = 86400000;
const dayAt = (year, month, day) => Date.UTC(year, month - 1, day) / DAY;
const FORMATS = new Map(), formatOf = (locale, options) => { const key = locale + JSON.stringify(options); if (!FORMATS.has(key)) FORMATS.set(key, new Intl.DateTimeFormat(locale, options)); return FORMATS.get(key); };
const dayOf = (when, zone) => {
  if (typeof when === "string" && /^\d{4}-\d{2}-\d{2}([T ][\d:.]+)?$/.test(when)) return dayAt(+when.slice(0, 4), +when.slice(5, 7), +when.slice(8, 10));
  if (typeof when === "number" && Math.abs(when) < 1e7) return when;
  const date = new Date(typeof when === "number" && when >= 1e9 && when < 4e9 ? when * 1000 : when ?? NaN), p = {};
  if (isNaN(date)) return NaN;
  for (const { type, value } of formatOf("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(date)) p[type] = +value;
  return dayAt(p.year, p.month, p.day);
};
const partsOf = day => { const d = new Date(day * DAY); return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, n: d.getUTCDate(), weekday: d.getUTCDay() }; };
const sayDay = (day, locale, options = { weekday: "short", month: "short", day: "numeric" }) => formatOf(locale, { ...options, timeZone: "UTC" }).format(new Date(day * DAY));
const daysFrom = (first, n) => Array.from({ length: n }, (_, i) => first + i);
const weekOf = (day, firstWeekday = 0) => daysFrom(day - (partsOf(day).weekday - firstWeekday + 7) % 7, 7);
const streak = (markOf, today) => { if (markOf(today) === false) return 0; let n = 0; for (let day = markOf(today) ? today : today - 1; markOf(day) && n < 3660; day--) n++; return n; };
const midnights = (now, n = 3) => Array.from({ length: n }, (_, i) => { const d = new Date(now); return { at: new Date(d.getFullYear(), d.getMonth(), d.getDate() + i + 1).getTime() + 1000, state: {} }; });

// A day number as text "YYYY-MM-DD", the Worker's bucket key.
const keyOf = day => { const p = partsOf(day); return p.year + "-" + String(p.month).padStart(2, "0") + "-" + String(p.n).padStart(2, "0"); };
// The start of a day, in seconds, by the iPhone's own clock.
const startOf = day => { const p = partsOf(day); return Math.floor(new Date(p.year, p.month - 1, p.n).getTime() / 1000); };

// The motif: a pale moon that holds the cover, with a thin gold orbit across it.
const moon = (image, d, label) => ZStack({ width: d + 12, height: d + 12, label },
  Circle({ fill: MOON, width: d, height: d }),
  image ? Image(image, { mode: "fill", media: true, width: d - 8, height: d - 8, clip: "circle", label }) : Icon("music-note", { font: Math.round(d / 3), style: "fill", color: SKY }),
  Circle({ stroke: ARC, lineWidth: 2, lineCap: "round", trim: [0.05, 0.42], rotation: -90, width: d + 12, height: d + 12 }));

widget = {
  layout: 2,
  initialState: { days: {}, artist: null, song: null },
  refreshMinutes: 60,
  async load(ctx) {
    const today = dayOf(ctx.now, ctx.timeZone), week = weekOf(today, 1)[0], from = startOf(today - 34), wk = startOf(week);
    const get = async (path, name) => { const r = await fetch(API + path); if (!r.ok) throw new Error("HTTP " + r.status + " for " + name + ": " + (await r.text()).slice(0, 200)); return r.json(); };
    const [tr, ta, tt] = await Promise.all([get("/trends?bucket=day&from=" + from, "trends"), get("/top?type=artists&limit=1&from=" + wk, "top artists"), get("/top?type=tracks&limit=1&from=" + wk, "top songs")]);
    if (!tr || !Array.isArray(tr.buckets)) throw new Error("trends: no buckets");
    const days = {};
    for (const b of tr.buckets) if (b && typeof b.key === "string") days[b.key] = b.plays || 0;
    const a = ta && ta.items && ta.items[0], s = tt && tt.items && tt.items[0];
    ctx.state.days = days;
    ctx.state.artist = a ? { name: String(a.artist || ""), plays: a.plays || 0, image: okImage(a.image) } : null;
    ctx.state.song = s ? { name: String(s.track || ""), artist: String(s.artist || ""), plays: s.plays || 0 } : null;
  },
  timeline(ctx) { return midnights(ctx.now); },
  actions: { async refresh(ctx) { await widget.load(ctx); } },
  leftOut: { small: ["refresh"] },
  render(ctx) {
    const f = ctx.family, W = ctx.width, st = ctx.state, today = dayOf(ctx.now, ctx.timeZone);
    const root = { containerBackground: { linear: [SKY, HAZE, GLOW], from: "top", to: "bottom" }, tint: ARC, color: ink, lineGap: 3, padding: 4, ...FULL };
    const num = n => new Intl.NumberFormat(ctx.locale).format(n);
    const playsOn = day => st.days[keyOf(day)] || 0;
    const days = weekOf(today, 1), weekPlays = days.reduce((sum, d) => sum + (d <= today ? playsOn(d) : 0), 0);
    const run = streak(day => (playsOn(day) > 0 ? true : day === today ? undefined : false), today);
    const runText = run === 1 ? "1 day" : run + " days";
    const last28 = daysFrom(today - 27, 28), most28 = Math.max(1, ...last28.map(playsOn));
    const dots = (o = {}) => Dots({ data: last28.map(d => (playsOn(d) > 0 ? 0.35 + 0.65 * playsOn(d) / most28 : 0)), columns: 7, gap: 0.3, shape: "rounded", color: BAR, today: 27, label: "Days with plays, last 4 weeks", ...o });
    const again = Button({ action: "refresh" }, Icon("arrow-clockwise", { label: "Refresh", font: 17, color: gray, width: 32, height: 32, frameAlign: "topTrailing" }));

    // small: the listening streak, the last 4 weeks under it.
    if (f === "small") return VStack({ ...root, align: "leading", spacing: 4 },
      second("Streak", 15, LEFT), t(runText, 28, "bold", { contentTransition: "numericText", accentable: true, ...LEFT }),
      Spacer({ minLength: 0 }), dots({ width: 122, height: 56 }));

    // The week's bars: Mon to Sun, a dot on the base line for a day with none, today solid.
    const most = Math.max(1, ...days.map(playsOn));
    const bars = (h, w) => ZStack({ maxWidth: "infinity", label: num(weekPlays) + " plays this week, most on " + sayDay(days.reduce((a, b) => (playsOn(b) > playsOn(a) ? b : a)), ctx.locale, { weekday: "long" }) }, HStack({ align: "bottom", spacing: 0, maxWidth: "infinity" }, days.map(d => VStack({ spacing: 4, maxWidth: "infinity" },
      ZStack({ align: "bottom", width: w, height: h }, Capsule({ fill: d > today ? { color: ink, opacity: 0.12 } : BAR, opacity: d === today || d > today ? 1 : 0.7, width: w, height: d > today ? w : Math.max(w, playsOn(d) / most * h) })),
      t(sayDay(d, ctx.locale, { weekday: "narrow" }), 13, "regular", { color: d === today ? ink : muted })))));
    const artistName = st.artist ? st.artist.name : "No plays yet";
    const songLine = st.song ? "Top song: " + st.song.name : "Your week starts here";
    const total = HStack({ spacing: 6 }, Icon("music-note", { font: 17, style: "fill", color: ARC }), t(num(weekPlays) + (f === "medium" ? " plays" : " plays this week"), 15, "semibold", { contentTransition: "numericText" }));

    if (f === "medium") return ZStack({ ...root, align: "topTrailing" },
      HStack({ spacing: 16, ...FULL },
        moon(st.artist && st.artist.image, 84, "Top artist this week"),
        VStack({ align: "leading", spacing: 6, ...FULL },
          second("Top artist", 15, { padding: { trailing: 32 }, ...LEFT }), t(artistName, 20, "bold", { accentable: true, minScale: 0.8, ...LEFT }),
          second(songLine, 15, LEFT), Spacer({ minLength: 0 }),
          HStack({ spacing: 12, maxWidth: "infinity" }, total, bars(22, 6)))),
      again);

    // large and up: the week on top, the bars, then the streak with 4 weeks of dots.
    const tall = f === "extraLarge";
    const head = ZStack({ align: "topTrailing", maxWidth: "infinity" }, HStack({ spacing: 16, maxWidth: "infinity" },
      moon(st.artist && st.artist.image, tall ? 120 : 72, "Top artist this week"),
      VStack({ align: "leading", spacing: 4, maxWidth: "infinity" },
        second("Top artist", 15, { padding: { trailing: 32 }, ...LEFT }), t(artistName, 28, "bold", { accentable: true, minScale: 0.7, ...LEFT }),
        second(songLine, 15, { lineLimit: 2, ...LEFT }))), again);
    const streakBlock = HStack({ spacing: 16, maxWidth: "infinity" },
      VStack({ align: "leading", spacing: 2 }, second("Listening streak", 15), t(runText, 34, "bold", { contentTransition: "numericText" }) ),
      dots({ width: tall ? 140 : 112, height: tall ? 80 : 56 }));
    return VStack({ ...root, align: "leading", spacing: 16 }, head, Spacer({ minLength: 0 }), total, bars(tall ? 120 : 44, tall ? 14 : 10), Spacer({ minLength: 0 }), streakBlock);
  },
  extraWide: ctx => widget.render({ ...ctx, family: "large" }),
  lockScreen: {
    circular: ctx => { const today = dayOf(ctx.now, ctx.timeZone), on = d => (ctx.state.days || {})[keyOf(d)] || 0, n = streak(d => (on(d) > 0 ? true : d === today ? undefined : false), today);
      return VStack({ spacing: 0 }, Icon("fire", { font: 20, style: "fill", label: "Streak" }), Text(String(n), { font: 15, weight: "semibold", lineLimit: 1, minScale: 0.6 })); },
    rectangular: ctx => VStack({ align: "leading", spacing: 0, maxWidth: "infinity", frameAlign: "leading" },
      Text("This week", { font: 15, weight: "semibold", lineLimit: 1 }),
      Text(ctx.state.artist ? ctx.state.artist.name : "No plays yet", { font: 15, lineLimit: 1 }),
      Text(ctx.state.song ? ctx.state.song.name : "", { font: 15, color: "secondary", lineLimit: 1 })),
    inline: ctx => { const today = dayOf(ctx.now, ctx.timeZone), on = d => (ctx.state.days || {})[keyOf(d)] || 0, n = streak(d => (on(d) > 0 ? true : d === today ? undefined : false), today);
      return Text(n + "-day listening streak", { lineLimit: 1 }); },
  },
};
