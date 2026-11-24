"use strict";
// Scores with betting lines for one league, from a "scoreboard" source (ESPN,
// lines by the sportsbook ESPN lists). With the widget filling the screen, a
// tap on a game opens it: the score by period, who is leading it, where it is
// being shown with a button that asks Clank to put it on, and every line. The
// page stays live while it is open.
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

  // A college team's place in the top 25, or nothing. Unranked teams arrive
  // as 99, and leagues without rankings leave it out.
  function rankOf(side) {
    const rank = side.curatedRank?.current;
    return rank >= 1 && rank <= 25 ? rank : null;
  }

  function nameWithRank(side) {
    const rank = rankOf(side);
    return rank ? `#${rank} ${side.team.displayName}` : side.team.displayName;
  }

  // A score rolls to its new value (the kit's number), so a point going up is
  // seen to go up. Scores arrive as text; anything that is not a number is
  // shown as it came.
  // A team's badge, asked for at about the size it is shown. The scoreboard
  // gives a 500 pixel picture for a slot a twentieth of that; with a hundred
  // of them on a dashboard, unpacking them made the tablet stall as it slid in.
  function badge(address, pixels) {
    const logo = element("img");
    logo.alt = "";
    logo.decoding = "async";
    const path = /^https:\/\/a\.espncdn\.com(\/i\/[\w\/.-]+)$/.exec(address)?.[1];
    logo.src = path ? `https://a.espncdn.com/combiner/i?img=${path}&h=${pixels}&w=${pixels}` : address;
    return logo;
  }

  function teamRow(side, state, event, number) {
    const row = element("div", side.winner ? "team winner" : "team");
    if (side.team.logo) {
      row.append(badge(side.team.logo, 64));
    }
    const rank = rankOf(side);
    if (rank) row.append(element("span", "rank", String(rank)));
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
    addRow(["", nameWithRank(away), nameWithRank(home)], "th");
    addRow(["Spread", price(odds.pointSpread?.away?.close), price(odds.pointSpread?.home?.close)]);
    addRow(["Moneyline", price(odds.moneyline?.away?.close), price(odds.moneyline?.home?.close)]);
    addRow(["Moneyline at open", price(odds.moneyline?.away?.open), price(odds.moneyline?.home?.open)]);
    addRow(["Total", `Over ${price(odds.total?.over?.close)}`, `Under ${price(odds.total?.under?.close)}`]);
    return table;
  }

  // "1st", "2nd", ... then "OT" for whatever comes after the regular periods.
  function periodName(period, regular) {
    if (period > regular) return period === regular + 1 ? "OT" : `${period - regular}OT`;
    return ["1st", "2nd", "3rd", "4th"][period - 1] ?? String(period);
  }

  // The score period by period, one row a team.
  function periodTable(game, away, home) {
    const periods = Math.max(away.linescores?.length ?? 0, home.linescores?.length ?? 0);
    if (!periods) return null;
    const regular = game.format?.regulation?.periods ?? 4;
    const table = element("table", "detail-table scores-periods");
    const head = element("tr");
    head.append(element("th", "", ""), ...Array.from({ length: periods }, (_, index) => element("th", "", periodName(index + 1, regular))), element("th", "", "Total"));
    table.append(head);
    for (const side of [away, home]) {
      const row = element("tr", side.winner ? "winner" : "");
      row.append(
        element("td", "", `${rankOf(side) ? `#${rankOf(side)} ` : ""}${side.team.abbreviation}`),
        ...Array.from({ length: periods }, (_, index) => element("td", "", side.linescores?.[index]?.displayValue ?? "")),
        element("td", "total", side.score)
      );
      table.append(row);
    }
    return table;
  }

  // Who is leading the game in what: "Passing: D. Raiola (NEB) 21/34, 234 YDS".
  function leaderRows(game) {
    const teams = new Map(game.competitors.map((side) => [side.team.id, side.team.abbreviation]));
    return (game.leaders ?? []).flatMap((kind) => {
      const best = kind.leaders?.[0];
      if (!best?.athlete) return [];
      const team = teams.get(best.team?.id ?? best.athlete.team?.id);
      return [listRow({ figure: kind.shortDisplayName ?? kind.displayName, main: `${best.athlete.shortName ?? best.athlete.displayName}${team ? ` (${team})` : ""}`, aside: best.displayValue })];
    });
  }

  // One game in full. It is built again each time the scores change, so it
  // reads the game afresh by its id.
  function gamePage(league, id, { load, ask, number }) {
    return async (content) => {
      const { events = [] } = await load(league);
      const event = events.find((other) => other.id === id);
      if (!event) throw new Error("That game is no longer on the scoreboard.");
      const game = event.competitions[0];
      const { away, home } = sides(game);
      const state = event.status.type.state;

      const board = element("div", `scores-board ${state}`);
      for (const side of [away, home]) {
        const team = element("div", side.winner ? "scores-side winner" : "scores-side");
        if (side.team.logo) {
          team.append(badge(side.team.logo, 160));
        }
        const points = Number(side.score);
        const score = element("div", "scores-points");
        if (state !== "pre" && Number.isFinite(points)) score.append(number(`page:${id}:${side.homeAway}`, points, { flash: state === "in" }));
        team.append(element("div", "scores-team", nameWithRank(side)), element("div", "muted", side.records?.[0]?.summary ?? ""), score);
        board.append(team);
      }
      content.append(board, element("p", "scores-status", event.status.type.detail ?? statusLabel(event)));

      const situation = game.situation;
      if (state === "in" && (situation?.downDistanceText || situation?.lastPlay?.text)) {
        content.append(element("p", "", [situation.downDistanceText, situation.lastPlay?.text].filter(Boolean).join(" · ")));
      }

      const channels = (game.broadcasts ?? []).flatMap((item) => item.names).join(", ");
      content.append(
        facts([
          ["Showing on", channels],
          ["Where", [game.venue?.fullName, game.venue?.address?.city].filter(Boolean).join(", ")],
          ["Crowd", game.attendance ? new Intl.NumberFormat().format(game.attendance) : undefined],
        ])
      );
      // Clank finds which of the tablet's apps carries the channel and goes to it.
      if (state === "in" && channels) {
        const row = element("div", "button-row");
        row.append(actionButton("Put it on", () => ask(`Put the ${event.name} game on. It is on ${channels}.`), "button primary"));
        content.append(row);
      }

      const periods = state === "pre" ? null : periodTable(game, away, home);
      if (periods) content.append(periods);
      const leaders = leaderRows(game);
      if (leaders.length) {
        const list = element("div", "scores-leaders");
        list.append(...leaders);
        content.append(list);
      }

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

  function gameCard(event, settings, open, number, justScored) {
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
    card.addEventListener("click", () => open(event));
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
      { key: "teams", personal: true, label: "Only these teams", type: "text", default: "", placeholder: "e.g. BUF, KC", hint: "Abbreviations; blank for all" },
      { key: "odds", label: "Show betting lines", type: "toggle", default: true },
      { key: "title", label: "Title", type: "text", default: "", placeholder: "e.g. SEC", hint: "Blank for the league's name" },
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
      .game .rank { margin-right: -0.2rem; color: var(--muted); font-size: 0.72rem; font-weight: 600; font-variant-numeric: tabular-nums; }
      .game .abbr { font-weight: 600; }
      .game .record { color: var(--muted); font-size: 0.72rem; }
      .game .score { font-weight: 600; }
      .game.post .team:not(.winner) { color: var(--muted); }
      .game .line { margin-top: 0.3rem; color: var(--accent); font-size: 0.78rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .game .line.muted { margin-top: 0.1rem; color: var(--muted); }
      .scores-board { display: grid; grid-template-columns: 1fr 1fr; gap: 1rem; }
      .scores-side { padding: 1rem; border: 1px solid var(--line); border-radius: 1rem; background: var(--bg); text-align: center; }
      .scores-side img { width: 3.2rem; height: 3.2rem; object-fit: contain; }
      .scores-team { font-size: 1.1rem; font-weight: 600; }
      .scores-points { min-height: 1.1em; font-size: 2.8rem; font-weight: 300; line-height: 1.1; }
      .scores-board.post .scores-side:not(.winner) { color: var(--muted); }
      .scores-status { color: var(--muted); font-weight: 600; text-align: center; }
      .scores-board.in + .scores-status { color: var(--red); }
      .scores-periods td, .scores-periods th { text-align: center; }
      .scores-periods td:first-child, .scores-periods th:first-child { text-align: left; }
      .scores-periods .total, .scores-periods .winner td:first-child { font-weight: 600; }
    `,
    render({ body, settings, refresh, detail, ask, sources, setTitle, load, number, notice }) {
      // The score of each live game when it was last drawn, to tell when one changes.
      const lastScores = new Map();
      refresh(20, async () => {
        const leagues = await sources("scoreboard");
        const league = settings.source ? leagues.find((source) => source.name === settings.source) : leagues[0];
        if (!league) throw new Error(settings.source ? `The league "${settings.source}" is not loaded. If it was just added, restart the server.` : "No scoreboard sources are configured");
        setTitle(settings.title?.trim() || league.label);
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
        const open = (event) => detail(event.shortName ?? event.name, gamePage(league.name, event.id, { load, ask, number }), { live: true });
        games.append(...wanted.map((event) => gameCard(event, settings, open, number, scored.has(event.id))));
        body.replaceChildren(games);
        // A score in a live game is the thing worth a glance.
        if (scored.size) notice();
      });
    },
  });
}
