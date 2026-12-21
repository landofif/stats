// Now playing: the song on Spotify right now (else the last stored play) and the total plays, from the stats Worker.
// The look follows the "a slice of life" album cover: a soft sky, a pale moon that holds the cover, a thin yellow orbit.
const API = "https://lastfm-stats.kzn-intranet.workers.dev";
const FULL = { maxWidth: "infinity", maxHeight: "infinity" };
const LEFT = { textAlign: "leading", maxWidth: "infinity", frameAlign: "leading" };
const SKY = { light: "#7FA6EC", dark: "#16224A" }, HAZE = { light: "#C4E7F7", dark: "#26366A" }, GLOW = { light: "#FCE6EE", dark: "#3A3264" };
const ink = { light: "#10224E", dark: "#F4F7FF" }, gray = { light: "#10224EB8", dark: "#F4F7FFB8" }, muted = { light: "#10224E9E", dark: "#F4F7FF8C" };
const ARC = { light: "#B88A00", dark: "#F5D86A" }, MOON = { light: "#FFFFFF", dark: "#E9EEFF" };
const t = (s, font, weight, o = {}) => Text(String(s), { font, weight, color: ink, lineLimit: 1, ...o });
const second = (s, font = 15, o = {}) => t(s, font, "regular", { color: gray, ...o });
const songLink = s => "https://open.spotify.com/search/" + encodeURIComponent(s.track + " " + s.artist);
const compact = (n, locale) => new Intl.NumberFormat(locale, n >= 10000 ? { notation: "compact", maximumSignificantDigits: 3 } : {}).format(n);


// The motif: a pale moon that holds the album cover, with a thin yellow orbit across it.
const moon = (song, d) => ZStack({ width: d + 12, height: d + 12, label: song ? "Cover of " + song.album : "No cover" },
  Circle({ fill: MOON, width: d, height: d }),
  song && song.image ? Image(song.image, { mode: "fill", media: true, width: d - 8, height: d - 8, clip: "circle", label: "Cover of " + song.album }) : Icon("music-note", { font: Math.round(d / 3), style: "fill", color: SKY }),
  Circle({ stroke: ARC, lineWidth: 2, lineCap: "round", trim: [0.05, 0.42], rotation: -90, width: d + 12, height: d + 12 }));

widget = {
  layout: 2,
  initialState: { now: null, last: null, recent: [], plays: null, at: 0 },
  refreshMinutes: 15,
  async load(ctx) {
    const [r, s] = await Promise.all([fetch(API + "/recent?limit=12"), fetch(API + "/summary")]);
    if (!r.ok) throw new Error("HTTP " + r.status + " for recent: " + (await r.text()).slice(0, 200));
    if (!s.ok) throw new Error("HTTP " + s.status + " for summary: " + (await s.text()).slice(0, 200));
    const rec = await r.json(), sum = await s.json();
    if (!rec || !Array.isArray(rec.tracks)) throw new Error("recent: no tracks list");
    const clean = x => ({ track: String(x.track || ""), artist: String(x.artist || ""), album: String(x.album || ""), image: /^https:\/\/(i\.scdn\.co|lastfm\.freetls\.fastly\.net)\//.test(x.image || "") ? x.image : "", ts: x.ts || 0 });
    ctx.state.now = rec.nowPlaying && rec.nowPlaying.track ? clean(rec.nowPlaying) : null;
    ctx.state.recent = rec.tracks.filter(x => x && x.track).map(clean);
    ctx.state.last = ctx.state.recent[0] || null;
    ctx.state.plays = typeof sum.count === "number" ? sum.count : ctx.state.plays;
    ctx.state.at = ctx.now;
  },
  actions: { async refresh(ctx) { await widget.load(ctx); } },
  leftOut: { small: ["refresh"] },
  render(ctx) {
    const f = ctx.family, W = ctx.width, H = ctx.height, st = ctx.state, song = st.now || st.last, live = !!st.now;
    const root = { containerBackground: { linear: [SKY, HAZE, GLOW], from: "top", to: "bottom" }, tint: ARC, color: ink, lineGap: 3, padding: 4, ...FULL };
    const label = live ? "Now playing" : song ? "Last played" : "Nothing yet";
    const plays = st.plays == null ? "– plays" : compact(st.plays, ctx.locale) + " plays";
    const again = Button({ action: "refresh" }, Icon("arrow-clockwise", { label: "Refresh", font: 17, color: gray, width: 32, height: 32, frameAlign: "topTrailing" }));
    const title = (size, lines) => t(song ? song.track : "Play a song", size, "bold", { lineLimit: lines, accentable: true, ...LEFT });
    const artist = size => second(song ? song.artist : "on Spotify", size, LEFT);
    const count = size => HStack({ spacing: 6 }, Icon("music-note", { font: 17, style: "fill", color: ARC }), t(plays, size, "semibold", { contentTransition: "numericText" }));

    if (f === "small") return VStack({ ...root, align: "leading", spacing: 4 },
      HStack({ align: "top", maxWidth: "infinity" }, moon(song, 40), Spacer({ minLength: 0 }), t(st.plays == null ? "–" : compact(st.plays, ctx.locale), 13, "semibold", { color: muted })),
      Spacer({ minLength: 0 }), title(15, 2), artist(13));

    if (f === "medium") return ZStack({ ...root, align: "topTrailing" },
      HStack({ spacing: 16, ...FULL },
        moon(song, 96),
        VStack({ align: "leading", spacing: 6, ...FULL, padding: { trailing: 28 } },
          second(label, 15), title(20, 2), artist(15), Spacer({ minLength: 0 }), count(15))),
      again);

    if (f === "extraWide") { const d = H - 52;
      return HStack({ ...root, spacing: 32 }, moon(song, d),
        ZStack({ align: "topTrailing", ...FULL }, VStack({ align: "leading", spacing: 6, ...FULL, frameAlign: "leading" },
          second(label, 15), Spacer({ minLength: 0 }), title(34, 2), artist(20), Spacer({ minLength: 0 }), count(20)), again)); }

    // large and extraLarge: the moon fills the sky, the song and the plays stand under it.
    const xl = f === "extraLarge", d = xl ? W - 80 : H - 204;
    return VStack({ ...root, align: "leading", spacing: 6 },
      HStack({ maxWidth: "infinity", height: 32 }, second(label, 15, LEFT), again),
      HStack({ maxWidth: "infinity", ...(xl ? { maxHeight: "infinity" } : {}) }, Spacer({ minLength: 0 }), moon(song, d), Spacer({ minLength: 0 })),
      title(xl ? 28 : 20, 2), artist(xl ? 20 : 15), Spacer({ minLength: 0 }),
      HStack({ maxWidth: "infinity" }, count(xl ? 20 : 17), Spacer({ minLength: 8 }), t(song && song.album ? song.album : "", 15, "regular", { color: muted, maxWidth: 150, frameAlign: "trailing", textAlign: "trailing", lineLimit: 1, minScale: 0.7, hidden: !(song && song.album) })));
  },
  extraWide: ctx => widget.render(ctx),
  lockScreen: {
    circular: ctx => { const s = ctx.state.now || ctx.state.last; return VStack({ spacing: 0 }, Icon("music-note", { font: 20, style: "fill", label: s ? "Music" : "No music" }), Text(ctx.state.plays == null ? "–" : compact(ctx.state.plays, ctx.locale), { font: 13, weight: "semibold", lineLimit: 1, minScale: 0.6 })); },
    rectangular: ctx => { const s = ctx.state.now || ctx.state.last; return VStack({ align: "leading", spacing: 0, maxWidth: "infinity", frameAlign: "leading" },
      Text(ctx.state.now ? "Now playing" : "Last played", { font: 15, weight: "semibold", lineLimit: 1 }),
      Text(s ? s.track : "Nothing yet", { font: 15, lineLimit: 1 }),
      Text(s ? s.artist : "", { font: 15, color: "secondary", lineLimit: 1 })); },
    inline: ctx => { const s = ctx.state.now || ctx.state.last; return Text(s ? "♪ " + s.track : "No song yet", { lineLimit: 1 }); },
  },
};
