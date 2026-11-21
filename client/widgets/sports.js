"use strict";
// Scores with betting lines for one league, from a "scoreboard" source (ESPN,
// lines by the sportsbook ESPN lists). Tap a game for the full odds.
{
  const timeFormat = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
  const dayFormat = new Intl.DateTimeFormat([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  const STATE_ORDER = { in: 0, pre: 1, post: 2 };

  function startLabel(date) {
    return date.toDateString() === new Date().toDateString() ? timeFormat.format(date) : dayFormat.format(date);
  }

  function statusLabel(event) {
    const { state, shortDetail } = event.status.type;
    return state === "pre" ? startLabel(new Date(event.date)) : shortDetail;
  }

  function sides(game) {
    return {
      away: game.competitors.find((team) => team.homeAway === "away") ?? game.competitors[0],
      home: game.competitors.find((team) => team.homeAway === "home") ?? game.competitors[1],
    };
  }

  // A score rolls to its new value (the kit's number), so a point going up is
  // seen to go up. Scores arrive as text; anything that is not a number is
  // shown as it came.
  function teamRow(side, state, event, number) {
    const row = element("div", side.winner ? "team winner" : "team");
    if (side.team.logo) {
      const logo = element("img");
      logo.src = side.team.logo;
      logo.alt = "";
      row.append(logo);
    }
    row.append(element("span", "abbr", side.team.abbreviation ?? side.team.shortDisplayName));
    row.append(element("span", "record grow", side.records?.[0]?.summary ?? ""));
    if (state !== "pre") {
      const score = element("span", "score");
      const points = Number(side.score);
      if (side.score !== "" && Number.isFinite(points)) score.append(number(`${event.id}:${side.homeAway}`, points, { flash: state === "in" }));
      else score.textContent = side.score;
      row.append(score);
    }
    return row;
  }

  // "CHA +196 · ATL -237"
  function moneylineText(odds, away, home) {
    const awayPrice = odds.moneyline?.away?.close?.odds;
    const homePrice = odds.moneyline?.home?.close?.odds;
    if (!awayPrice && !homePrice) return "";
    return `${away.team.abbreviation} ${awayPrice ?? "–"} · ${home.team.abbreviation} ${homePrice ?? "–"}`;
  }

  function price(entry) {
    if (!entry) return "–";
    // Totals arrive as "o44.5" / "u44.5"; the row already says over or under.
    const line = entry.line?.replace(/^[ou]/, "");
    if (!line) return entry.odds ?? "–";
    return entry.odds ? `${line} (${entry.odds})` : line;
  }

  function oddsTable(odds, away, home) {
    const table = element("table", "detail-table");
    const addRow = (cells, tag = "td") => {
      const row = element("tr");
      row.append(...cells.map((cell) => element(tag, "", cell)));
      table.append(row);
    };
    addRow(["", away.team.displayName, home.team.displayName], "th");
    addRow(["Spread", price(odds.pointSpread?.away?.close), price(odds.pointSpread?.home?.close)]);
    addRow(["Moneyline", price(odds.moneyline?.away?.close), price(odds.moneyline?.home?.close)]);
    addRow(["Moneyline at open", price(odds.moneyline?.away?.open), price(odds.moneyline?.home?.open)]);
    addRow(["Total", `Over ${price(odds.total?.over?.close)}`, `Under ${price(odds.total?.under?.close)}`]);
    return table;
  }

  function gameDetail(event) {
    return (content) => {
      const game = event.competitions[0];
      const { away, home } = sides(game);
      const state = event.status.type.state;
      const score = state === "pre" ? "" : `${away.team.abbreviation} ${away.score} – ${home.score} ${home.team.abbreviation} · `;
      content.append(element("p", "", `${score}${event.status.type.detail ?? statusLabel(event)}`));
      const where = [game.venue?.fullName, game.broadcasts?.flatMap((item) => item.names).join(", ")].filter(Boolean).join(" · ");
      if (where) content.append(element("p", "muted", where));
      const odds = game.odds?.[0];
      if (odds) {
        content.append(oddsTable(odds, away, home));
        content.append(element("p", "muted", `Lines from ${odds.provider?.displayName ?? odds.provider?.name ?? "the sportsbook"}. For information only.`));
      } else {
        content.append(element("p", "muted", state === "post" ? "Betting closed; the game is over." : "No betting lines posted for this game."));
      }
      const headline = game.headlines?.[0]?.shortLinkText ?? game.notes?.[0]?.headline;
      if (headline) content.append(element("p", "", headline));
    };
  }

  function gameCard(event, settings, expand, number, justScored) {
    const game = event.competitions[0];
    const { away, home } = sides(game);
    const state = event.status.type.state;
    const card = element("button", `game ${state}${justScored ? " scored" : ""}`);
    card.type = "button";
    card.append(element("div", "status", statusLabel(event)), teamRow(away, state, event, number), teamRow(home, state, event, number));
    const odds = game.odds?.[0];
    if (settings.odds && odds) {
      const total = odds.overUnder ? `O/U ${odds.overUnder}` : "";
      card.append(element("div", "line", [odds.details, total].filter(Boolean).join(" · ")));
      const moneyline = moneylineText(odds, away, home);
      if (moneyline) card.append(element("div", "line muted", moneyline));
    }
    card.addEventListener("click", () => expand(event.name ?? event.shortName, gameDetail(event)));
    return card;
  }

  function isWanted(event, settings) {
    const state = event.status.type.state;
    if (settings.show === "live" && state !== "in") return false;
    if (settings.show === "open" && state === "post") return false;
    const teams = settings.teams.toUpperCase().split(/[\s,]+/).filter(Boolean);
    if (!teams.length) return true;
    return event.competitions[0].competitors.some((side) => teams.includes(side.team.abbreviation));
  }

  registerWidget("scores", {
    accent: "var(--green)",
    name: "Scores and odds",
    description: "Live scores with spread, moneyline and total for a league. Tap a game for every line.",
    size: [6, 4],
    settings: [
      { key: "source", label: "League", type: "source", kind: "scoreboard" },
      { key: "show", label: "Games", type: "select", default: "all", options: [["all", "All"], ["open", "Live and upcoming"], ["live", "Live only"]] },
      { key: "teams", label: "Only these teams", type: "text", default: "", placeholder: "e.g. BUF, KC", hint: "Abbreviations; blank for all" },
      { key: "odds", label: "Show betting lines", type: "toggle", default: true },
    ],
    styles: `
      .games { display: grid; grid-template-columns: repeat(auto-fill, minmax(10.5rem, 1fr)); gap: 0.6rem; }
      .game { display: block; padding: 0.6rem 0.7rem; border: 1px solid var(--line); border-radius: 0.8rem; background: var(--bg); text-align: left; cursor: pointer; }
      .game .status { margin-bottom: 0.3rem; color: var(--muted); font-size: 0.75rem; font-weight: 600; }
      .game.in { border-color: color-mix(in srgb, var(--red) 60%, transparent); }
      .game.in .status { color: var(--red); }
      .game.in .status::before { content: "● "; animation: pulse 1.4s ease-in-out infinite; display: inline-block; margin-right: 0.3em; }
      .game.scored { animation: game-scored 2.4s ease-out; }
      @keyframes game-scored { 0%, 35% { background: color-mix(in srgb, var(--accent) 22%, var(--bg)); } 100% { background: var(--bg); } }
      .game { transition: transform 0.12s ease; }
      .game:active { transform: scale(0.97); }
      .game .team { display: flex; align-items: center; gap: 0.45rem; padding: 0.1rem 0; font-size: 0.95rem; }
      .game .team img { width: 1.25rem; height: 1.25rem; object-fit: contain; }
      .game .abbr { font-weight: 600; }
      .game .record { color: var(--muted); font-size: 0.72rem; }
      .game .score { font-weight: 600; }
      .game.post .team:not(.winner) { color: var(--muted); }
      .game .line { margin-top: 0.3rem; color: var(--accent); font-size: 0.78rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .game .line.muted { margin-top: 0.1rem; color: var(--muted); }
    `,
    render({ body, settings, refresh, expand, sources, setTitle, load, number, notice }) {
      // The score of each live game when it was last drawn, to tell when one changes.
      const lastScores = new Map();
      refresh(20, async () => {
        const leagues = await sources("scoreboard");
        const league = settings.source ? leagues.find((source) => source.name === settings.source) : leagues[0];
        if (!league) throw new Error(settings.source ? `The league "${settings.source}" is not loaded. If it was just added, restart the server.` : "No scoreboard sources are configured");
        setTitle(league.label);
        const { events = [] } = await load(league.name);
        const wanted = events
          .filter((event) => isWanted(event, settings))
          .sort((a, b) => STATE_ORDER[a.status.type.state] - STATE_ORDER[b.status.type.state] || new Date(a.date) - new Date(b.date));
        if (!wanted.length) return body.replaceChildren(message("No games to show"));
        const scored = new Set();
        for (const event of wanted) {
          if (event.status.type.state !== "in") continue;
          const score = event.competitions[0].competitors.map((side) => side.score).join("-");
          if (lastScores.has(event.id) && lastScores.get(event.id) !== score) scored.add(event.id);
          lastScores.set(event.id, score);
        }
        const games = element("div", "games");
        games.append(...wanted.map((event) => gameCard(event, settings, expand, number, scored.has(event.id))));
        body.replaceChildren(games);
        // A score in a live game is the thing worth a glance.
        if (scored.size) notice();
      });
    },
  });
}
