"use strict";
// Odds board for one league from an "odds" source (The Odds API): moneyline,
// spread and total, either the best price across sportsbooks or one book.
// Games already under way carry in-play odds. Tap a game to compare every book.
{
  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
  const dayFormat = new Intl.DateTimeFormat([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  const BOOKS = [
    ["best", "Best price across books"],
    ["draftkings", "DraftKings"],
    ["fanduel", "FanDuel"],
    ["betmgm", "BetMGM"],
    ["williamhill_us", "Caesars"],
    ["espnbet", "ESPN BET"],
    ["betrivers", "BetRivers"],
  ];

  const signed = (value) => (value > 0 ? `+${value}` : String(value));

  function outcome(book, market, name) {
    return book.markets.find((item) => item.key === market)?.outcomes.find((item) => item.name === name);
  }

  // Whether outcome `a` is a better bet than `b`. Books post different lines, so
  // for spreads and totals the friendlier line wins before price is compared:
  // more points for a spread, a lower bar for an over, a higher one for an under.
  function isBetter(a, b, market) {
    if (market !== "h2h" && a.point !== b.point) {
      return a.name === "Over" ? a.point < b.point : a.point > b.point;
    }
    return a.price > b.price;
  }

  // The outcome to show for a game: from the chosen book, or the best on offer.
  function pick(event, bookKey, market, name) {
    const books = bookKey === "best" ? event.bookmakers : event.bookmakers.filter((book) => book.key === bookKey);
    let top = null;
    for (const book of books) {
      const found = outcome(book, market, name);
      if (found && (!top || isBetter(found, top, market))) top = { ...found, book: book.title };
    }
    return top;
  }

  function startLabel(date) {
    return date.toDateString() === new Date().toDateString() ? timeFormat.format(date) : dayFormat.format(date);
  }

  function isLive(event) {
    return new Date(event.commence_time) <= Date.now();
  }

  // Live scores by team name from the matching ESPN scoreboard source, if any.
  async function loadScores(sourceName) {
    const scores = new Map();
    try {
      const { events = [] } = await loadSource(sourceName.replace(/^odds_/, "scores_"));
      for (const event of events) {
        if (event.status.type.state === "pre") continue;
        for (const side of event.competitions[0].competitors) {
          scores.set(side.team.displayName, { score: side.score, detail: event.status.type.shortDetail });
        }
      }
    } catch {
      // No scoreboard for this league; the odds still stand on their own.
    }
    return scores;
  }

  function teamRow(event, team, settings, scores) {
    const row = element("div", "side");
    const spread = pick(event, settings.book, "spreads", team);
    const moneyline = pick(event, settings.book, "h2h", team);
    row.append(element("span", "name grow", team));
    if (scores.has(team)) row.append(element("span", "score", scores.get(team).score));
    row.append(
      element("span", "spread", spread ? `${signed(spread.point)} (${signed(spread.price)})` : "–"),
      element("span", "price", moneyline ? signed(moneyline.price) : "–")
    );
    return row;
  }

  function gameCard(event, settings, scores, expand) {
    const live = isLive(event);
    const card = element("button", live ? "odds-game live" : "odds-game");
    card.type = "button";
    const detail = scores.get(event.home_team)?.detail;
    card.append(element("div", "status", live ? `LIVE${detail ? ` · ${detail}` : ""}` : startLabel(new Date(event.commence_time))));
    card.append(teamRow(event, event.away_team, settings, scores), teamRow(event, event.home_team, settings, scores));
    const over = pick(event, settings.book, "totals", "Over");
    const under = pick(event, settings.book, "totals", "Under");
    const footer = [];
    if (over) footer.push(`O ${over.point} (${signed(over.price)})`);
    if (under) footer.push(`U ${under.point} (${signed(under.price)})`);
    footer.push(`${event.bookmakers.length} ${event.bookmakers.length === 1 ? "book" : "books"}`);
    card.append(element("div", "totals", footer.join(" · ")));
    card.addEventListener("click", () => expand(`${event.away_team} at ${event.home_team}`, gameDetail(event)));
    return card;
  }

  function gameDetail(event) {
    return (content) => {
      const live = isLive(event);
      content.append(element("p", live ? "bad" : "muted", live ? "In play: these are live odds" : `Starts ${new Date(event.commence_time).toLocaleString()}`));
      if (!event.bookmakers.length) return content.append(element("p", "muted", "No sportsbook is offering this game right now."));
      const table = element("table", "detail-table");
      const header = element("tr");
      const columns = ["Sportsbook", `${event.away_team} ML`, `${event.home_team} ML`, "Home spread", "Total", "Updated"];
      header.append(...columns.map((text) => element("th", "", text)));
      table.append(header);
      const bestAway = pick(event, "best", "h2h", event.away_team)?.price;
      const bestHome = pick(event, "best", "h2h", event.home_team)?.price;
      for (const book of event.bookmakers) {
        const away = outcome(book, "h2h", event.away_team);
        const home = outcome(book, "h2h", event.home_team);
        const spread = outcome(book, "spreads", event.home_team);
        const over = outcome(book, "totals", "Over");
        const under = outcome(book, "totals", "Under");
        const row = element("tr");
        row.append(
          element("td", "", book.title),
          element("td", away?.price === bestAway ? "figure" : "", away ? signed(away.price) : "–"),
          element("td", home?.price === bestHome ? "figure" : "", home ? signed(home.price) : "–"),
          element("td", "", spread ? `${signed(spread.point)} (${signed(spread.price)})` : "–"),
          element("td", "", over ? `${over.point} (o ${signed(over.price)} / u ${under ? signed(under.price) : "–"})` : "–"),
          element("td", "muted", timeAgo(new Date(book.last_update)))
        );
        table.append(row);
      }
      content.append(table, element("p", "muted", "Best moneyline price for each side is highlighted. For information only."));
    };
  }

  registerWidget("odds", {
    accent: "var(--green)",
    name: "Odds board",
    description: "Live and pre-game moneyline, spread and total across sportsbooks. Tap a game to compare books.",
    size: [6, 4],
    settings: [
      { key: "source", label: "League", type: "source", kind: "odds" },
      { key: "book", label: "Sportsbook", type: "select", default: "best", options: BOOKS },
      { key: "show", label: "Games", type: "select", default: "all", options: [["all", "Live and upcoming"], ["live", "Live only"]] },
      { key: "teams", personal: true, label: "Only these teams", type: "text", default: "", placeholder: "e.g. Bills, Chiefs", hint: "Part of a team name; blank for all" },
    ],
    styles: `
      .odds { display: flex; flex-direction: column; height: 100%; }
      .odds .summary { display: flex; align-items: center; gap: 0.7rem; margin-bottom: 0.5rem; font-size: 0.8rem; }
      .odds .games { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: none; display: grid; grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr)); gap: 0.6rem; align-content: start; }
      .odds-game { display: block; padding: 0.6rem 0.7rem; border: 1px solid var(--line); border-radius: 0.8rem; background: var(--bg); text-align: left; cursor: pointer; }
      .odds-game .status { margin-bottom: 0.3rem; color: var(--muted); font-size: 0.75rem; font-weight: 600; }
      .odds-game.live { border-color: color-mix(in srgb, var(--red) 60%, transparent); }
      .odds-game.live .status { color: var(--red); animation: pulse 1.4s ease-in-out infinite; }
      .odds-game { transition: transform 0.12s ease; }
      .odds-game:active { transform: scale(0.97); }
      .odds-game .side { display: flex; align-items: baseline; gap: 0.6rem; padding: 0.1rem 0; font-size: 0.9rem; }
      .odds-game .name { overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
      .odds-game .score { font-weight: 600; }
      .odds-game .spread { flex: none; color: var(--muted); font-size: 0.8rem; }
      .odds-game .price { flex: none; width: 3.2rem; color: var(--accent); font-weight: 600; text-align: right; }
      .odds-game .totals { margin-top: 0.3rem; color: var(--muted); font-size: 0.75rem; }
    `,
    render({ body, settings, refresh, expand, sources, action, setTitle, load }) {
      async function draw() {
        const leagues = await sources("odds");
        const league = settings.source ? leagues.find((source) => source.name === settings.source) : leagues[0];
        if (!league) throw new Error(settings.source ? `The league "${settings.source}" is not loaded. If it was just added, restart the server.` : "No odds sources are configured");
        setTitle(`${league.label} odds`);
        const [data, scores] = await Promise.all([load(league.name), loadScores(league.name)]);
        const wanted = settings.teams.toLowerCase().split(",").map((text) => text.trim()).filter(Boolean);
        const events = data.body
          .filter((event) => settings.show !== "live" || isLive(event))
          .filter((event) => !wanted.length || wanted.some((text) => `${event.home_team} ${event.away_team}`.toLowerCase().includes(text)))
          .sort((a, b) => new Date(a.commence_time) - new Date(b.commence_time));

        const wrap = element("div", "odds");
        const summary = element("div", "summary");
        const remaining = data.headers?.["x-requests-remaining"];
        const refreshButton = actionButton("Refresh", async () => {
          refreshButton.disabled = true;
          await action(league.name, "refresh");
          await draw();
        });
        summary.append(
          element("span", "summary-note grow", remaining ? `${Math.round(Number(remaining))} API credits left` : ""),
          refreshButton
        );
        const games = element("div", "games");
        games.append(...events.map((event) => gameCard(event, settings, scores, expand)));
        if (!events.length) games.append(message("No games to show"));
        wrap.append(summary, games);
        body.replaceChildren(wrap);
      }

      // The server decides how often the API is really called (refresh_seconds).
      refresh(60, draw);
    },
  });
}
