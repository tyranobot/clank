"use strict";
// Advanced statistics for one game, of any sport on the scoreboards, from the
// "game_summary" source (ESPN's game summary). The game is what is picked on
// the dashboard under "league" (a scoreboard source, such as scores_nfl) and
// "event" (ESPN's game id); with nothing picked, every widget follows the same
// game: the best one being played now, or else the next to start.
//
//   game-pick      the score, and the list of every game to choose from
//   game-flow      win probability through the game (the score margin where
//                  ESPN gives no probability), and the plays that swung it
//   game-compare   the two teams side by side on measures worked out from the
//                  plays and the box score: success rate and explosive plays
//                  in football, efficiency per possession in basketball,
//                  shooting and saves in hockey; then the whole box score
//   game-plays     every drive (football) or play, newest first
//   game-players   each player's line, team by team
{
  // Each scoreboard source, and where ESPN keeps its games' summaries.
  const LEAGUES = [
    ["scores_nfl", "football", "nfl", "NFL"],
    ["scores_ncaaf", "football", "college-football", "College football"],
    ["scores_nba", "basketball", "nba", "NBA"],
    ["scores_ncaab", "basketball", "mens-college-basketball", "College basketball"],
    ["scores_nhl", "hockey", "nhl", "NHL"],
    ["scores_mlb", "baseball", "mlb", "MLB"],
    ["scores_epl", "soccer", "eng.1", "Premier League"],
    ["scores_mls", "soccer", "usa.1", "MLS"],
  ];
  const STATE_ORDER = { in: 0, pre: 1, post: 2 };
  const SEC = "8";
  const timeFormat = new Intl.DateTimeFormat([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  const oneDecimal = new Intl.NumberFormat([], { maximumFractionDigits: 1, minimumFractionDigits: 1 });

  const SHARED_STYLES = `
    .gs-wrap { display: flex; flex-direction: column; gap: 0.5rem; height: 100%; min-height: 0; }
    .gs-chart { flex: 1; min-height: 90px; display: flex; flex-direction: column; }
    .gs-maxchart { height: min(52vh, 420px); flex: none; display: flex; flex-direction: column; }
    .gs-chart .kit-chart, .gs-maxchart .kit-chart { flex: 1; min-height: 0; }
    .gs-muted { color: var(--muted); }
    .gs-live { color: var(--green); }
    .gs-head { font-size: max(0.8rem, min(7cqh, 4cqw)); color: var(--muted); }
    .gs-section { margin: 0.8rem 0 0.3rem; font-size: 0.85rem; letter-spacing: 0.06em; text-transform: uppercase; color: var(--muted); }
  `;

  function badge(address, pixels) {
    const logo = element("img", "gs-badge");
    logo.alt = "";
    logo.decoding = "async";
    const path = /^https:\/\/a\.espncdn\.com(\/i\/[\w\/.-]+)$/.exec(address ?? "")?.[1];
    logo.src = path ? `https://a.espncdn.com/combiner/i?img=${path}&h=${pixels}&w=${pixels}` : address;
    return logo;
  }

  // ---- Which game ----

  function rankOf(side) {
    const rank = side.curatedRank?.current;
    return rank >= 1 && rank <= 25 ? rank : null;
  }

  // Among games in the same state: SEC games first (the person's league),
  // then those with ranked teams, then the rest.
  function interest(event) {
    const sides = event.competitions?.[0]?.competitors ?? [];
    const sec = sides.some((side) => side.team?.conferenceId === SEC) ? 0 : 1;
    const ranked = sides.filter(rankOf).length;
    return sec * 10 + (2 - ranked);
  }

  async function allGames(load) {
    const lists = await Promise.all(
      LEAGUES.map(async ([source, sport, league, label]) => {
        const { events = [] } = await load(source).catch(() => ({}));
        return events.map((event) => ({ source, sport, league, label, event }));
      })
    );
    return lists.flat();
  }

  function stateOf(item) {
    return item.event.status?.type?.state ?? "pre";
  }

  const DAY_MS = 86400000;
  const LOOK_BACK_DAYS = 4;
  const dayKey = (date) => `${date.getFullYear()}${String(date.getMonth() + 1).padStart(2, "0")}${String(date.getDate()).padStart(2, "0")}`;

  // The games that finished on the most recent day before today that had
  // any, looking back a few days (ESPN answers one day at a time).
  async function recentGames(load) {
    for (let back = 1; back <= LOOK_BACK_DAYS; back += 1) {
      const dates = dayKey(new Date(Date.now() - back * DAY_MS));
      const lists = await Promise.all(
        LEAGUES.map(async ([source, sport, league, label]) => {
          const { events = [] } = (await load("recent_scores", { sport, league, dates }).catch(() => null)) ?? {};
          // Out of season ESPN answers any day with the season's last game,
          // so only games that really began within these few days count.
          const since = Date.now() - (LOOK_BACK_DAYS + 1) * DAY_MS;
          return (events ?? []).filter((event) => Date.parse(event.date) > since).map((event) => ({ source, sport, league, label, event, recent: true }));
        })
      );
      const found = lists.flat();
      if (found.length) return found;
    }
    return [];
  }

  // Among finished games: the person's leagues in order (football first),
  // then SEC and ranked games, then the latest.
  function headline(games) {
    const rankOfLeague = (item) => LEAGUES.findIndex(([source]) => source === item.source);
    return [...games].sort((a, b) => rankOfLeague(a) - rankOfLeague(b) || interest(a.event) - interest(b.event) || Date.parse(b.event.date) - Date.parse(a.event.date))[0] ?? null;
  }

  // The soonest game yet to start, for the line about what is next.
  function nextUp(games) {
    return [...games].filter((item) => stateOf(item) === "pre").sort((a, b) => Date.parse(a.event.date) - Date.parse(b.event.date) || interest(a.event) - interest(b.event))[0] ?? null;
  }

  const choiceOf = (item) => ({ source: item.source, sport: item.sport, league: item.league, label: item.label, id: item.event.id });

  // The game every widget shows: the one picked; or else the best live game;
  // or else the headline game of those finished today, or of the last day
  // that had any; or, failing all of those, the next to start.
  async function chosen({ load, picked }) {
    const source = picked("league");
    const event = picked("event");
    const known = LEAGUES.find(([name]) => name === source);
    if (known && event) return { source, sport: known[1], league: known[2], label: known[3], id: event };
    const games = await allGames(load);
    const live = games.filter((item) => stateOf(item) === "in").sort((a, b) => interest(a.event) - interest(b.event));
    if (live.length) return choiceOf(live[0]);
    // A league out of season leaves its last game on the scoreboard for
    // months; only a game that began in the last day and a half counts.
    const fresh = (item) => Date.parse(item.event.date) > Date.now() - 1.5 * DAY_MS;
    const finished = headline(games.filter((item) => stateOf(item) === "post" && fresh(item))) ?? headline(await recentGames(load));
    if (finished) return choiceOf(finished);
    const next = nextUp(games);
    return next ? choiceOf(next) : null;
  }

  function sidesOf(event) {
    const sides = event.competitions?.[0]?.competitors ?? [];
    return { away: sides.find((side) => side.homeAway === "away") ?? sides[0], home: sides.find((side) => side.homeAway === "home") ?? sides[1] };
  }

  function matchupName(event) {
    const { away, home } = sidesOf(event);
    const name = (side) => `${rankOf(side ?? {}) ? `${rankOf(side)} ` : ""}${side?.team?.abbreviation ?? ""}`;
    return `${name(away)} at ${name(home)}`;
  }

  async function gameData(context) {
    const game = await chosen(context);
    if (!game) throw new Error("There are no games on the scoreboards today.");
    const data = await context.load("game_summary", { sport: game.sport, league: game.league, event: game.id });
    if (!data?.game?.teams?.length) throw new Error("ESPN has nothing on this game yet.");
    const home = data.game.teams.find((team) => team.home === "home") ?? data.game.teams[1];
    const away = data.game.teams.find((team) => team.home === "away") ?? data.game.teams[0];
    return { game, data, home, away, state: data.game.state ?? "pre" };
  }

  function statusText(data) {
    if (data.game.state === "pre" && data.game.date) return timeFormat.format(new Date(data.game.date));
    return data.game.detail ?? "";
  }

  // ---- Plays in order, with when each happened and the win chance after it ----

  function drivesOf(data) {
    const drives = [...(data.drives ?? [])];
    const current = data.current;
    if (current?.list?.length && !drives.some((drive) => drive.list?.[0]?.id === current.list[0].id)) drives.push({ ...current, live: true });
    else if (current?.list?.length) drives[drives.length - 1] = { ...drives[drives.length - 1], live: true };
    return drives;
  }

  function timeline(data) {
    const seen = new Set();
    const plays = (data.plays?.length ? data.plays : drivesOf(data).flatMap((drive) => (drive.list ?? []).map((play) => ({ ...play, team: drive.team })))).filter((play) => {
      if (!play?.id || seen.has(play.id)) return false;
      seen.add(play.id);
      return true;
    });
    const chances = new Map((data.wp ?? []).map((entry) => [entry.play, entry.p]));
    let last = 0;
    return plays.map((play) => {
      let x = Math.floor(Date.parse(play.at) / 1000) || last + 1;
      if (x <= last) x = last + 1;
      last = x;
      return { ...play, x, chance: chances.has(play.id) ? chances.get(play.id) : null };
    });
  }

  function periodLabel(sport, period) {
    if (!period) return "";
    if (sport === "baseball") return `Inning ${period}`;
    if (sport === "hockey") return period > 3 ? "OT" : `P${period}`;
    if (sport === "soccer") return period > 2 ? "ET" : `H${period}`;
    return period > 4 ? "OT" : `Q${period}`;
  }

  // ---- Measures ----

  function statMap(data, teamId) {
    const team = (data.teams ?? []).find((entry) => entry.id === teamId);
    return new Map((team?.stats ?? []).map((stat) => [stat.name, stat.value]));
  }

  const num = (text) => {
    const value = Number(String(text ?? "").replace(/[^\d.\-]/g, ""));
    return Number.isFinite(value) && String(text ?? "").trim() !== "" ? value : null;
  };
  const pair = (text) => {
    const [made, tried] = String(text ?? "").split(/[-/]/).map(Number);
    return Number.isFinite(made) && Number.isFinite(tried) ? [made, tried] : null;
  };
  const percent = (value) => (value == null || !Number.isFinite(value) ? "–" : `${Math.round(value * 100)}%`);
  const tenth = (value) => (value == null || !Number.isFinite(value) ? "–" : oneDecimal.format(value));
  const ratio = (a, b) => (b ? a / b : null);

  // A row: what it is, each side's value as shown and as a number, which way
  // is better ("high", "low" or none), and what it means. Given as (label,
  // awayText, homeText, awayNumber, homeNumber, better, about), or as (label,
  // awayText, homeText, better, about) when the numbers can be read from the
  // text.
  function row(...args) {
    const [label, away, home] = args;
    const [awayValue, homeValue, better, about] = args.length >= 7 ? args.slice(3) : [num(away), num(home), args[3], args[4]];
    const finite = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
    return { label, away: String(away ?? "–"), home: String(home ?? "–"), awayValue: finite(awayValue), homeValue: finite(homeValue), better: better ?? null, about: about ?? null };
  }

  const isPass = (type) => /pass|sack|interception/i.test(type ?? "") && !/two-point|conversion/i.test(type ?? "");
  const isRush = (type) => /rush/i.test(type ?? "") && !/two-point|conversion/i.test(type ?? "");

  // Whether a down did its job: 40% of the distance on first down, 60% on
  // second, all of it on third or fourth. The usual definition of success.
  function succeeded(play) {
    if (play.turnover) return false;
    const gained = play.yds ?? 0;
    if (play.ytg != null && gained >= play.ytg) return true;
    const need = play.down === 1 ? 0.4 : play.down === 2 ? 0.6 : 1;
    return gained >= need * (play.dist ?? 10);
  }

  function footballRows(data, away, home) {
    const drives = drivesOf(data);
    const blank = () => ({ plays: 0, wins: 0, yards: 0, big: 0, early: 0, earlyPass: 0, pass: 0, passWins: 0, rush: 0, rushWins: 0, drives: 0, points: 0, quick: 0, start: 0, starts: 0 });
    const tally = { [away.id]: blank(), [home.id]: blank() };
    let before = { home: 0, away: 0 };
    for (const drive of drives) {
      const side = tally[drive.team];
      const list = drive.list ?? [];
      const end = list[list.length - 1];
      const after = end ? { home: end.home ?? before.home, away: end.away ?? before.away } : before;
      if (side) {
        side.drives += 1;
        const which = drive.team === home.id ? "home" : "away";
        side.points += Math.max(0, after[which] - before[which]);
        if ((drive.plays ?? 0) <= 3 && /punt/i.test(drive.result ?? "")) side.quick += 1;
        let first = true;
        for (const play of list) {
          const pass = isPass(play.type);
          const rush = isRush(play.type);
          if (!(pass || rush) || !(play.down >= 1)) continue;
          if (first && play.ytg != null) {
            side.start += 100 - play.ytg;
            side.starts += 1;
            first = false;
          }
          const win = succeeded(play);
          side.plays += 1;
          side.wins += win ? 1 : 0;
          side.yards += play.yds ?? 0;
          if ((rush && (play.yds ?? 0) >= 10) || (pass && (play.yds ?? 0) >= 20)) side.big += 1;
          if (play.down <= 2) {
            side.early += 1;
            side.earlyPass += pass ? 1 : 0;
          }
          if (pass) {
            side.pass += 1;
            side.passWins += win ? 1 : 0;
          } else {
            side.rush += 1;
            side.rushWins += win ? 1 : 0;
          }
        }
      }
      before = after;
    }
    const a = tally[away.id];
    const h = tally[home.id];
    const both = (get, show) => [show(get(a)), show(get(h)), get(a), get(h)];
    const field = (side) => (side.starts ? side.start / side.starts : null);
    const yardLine = (value) => (value == null ? "–" : value > 50 ? `Opp ${Math.round(100 - value)}` : `Own ${Math.round(value)}`);
    const awayBox = statMap(data, away.id);
    const homeBox = statMap(data, home.id);
    const boxPair = (name) => {
      const [x, y] = [pair(awayBox.get(name)), pair(homeBox.get(name))];
      return [awayBox.get(name) ?? "–", homeBox.get(name) ?? "–", x ? ratio(x[0], x[1]) : null, y ? ratio(y[0], y[1]) : null];
    };
    const rows = [
      row("Success rate", ...both((s) => ratio(s.wins, s.plays), percent), "high", "The share of plays that kept the offence on schedule: 40% of the distance on first down, 60% on second, all of it on third or fourth. The best single measure of how well an offence is moving."),
      row("Yards per play", ...both((s) => ratio(s.yards, s.plays), tenth), "high", "Yards gained on runs, passes and sacks, divided by those plays."),
      row("Explosive plays", ...both((s) => s.big, String), "high", "Runs of 10 yards or more and passes of 20 or more. Big plays decide most games."),
      row("Pass success", ...both((s) => ratio(s.passWins, s.pass), percent), "high", "Success rate on dropbacks: passes, sacks and interceptions."),
      row("Rush success", ...both((s) => ratio(s.rushWins, s.rush), percent), "high", "Success rate on designed runs."),
      row("Early-down pass rate", ...both((s) => ratio(s.earlyPass, s.early), percent), null, "How often a team throws on first and second down. Passing early tends to be the more efficient choice."),
      row("Points per drive", ...both((s) => ratio(s.points, s.drives), tenth), "high", "Points scored while the team had the ball, over its drives."),
      row("Three and outs", ...both((s) => s.quick, String), "low", "Drives of three plays or fewer that ended in a punt."),
      row("Average start", ...both(field, yardLine), "high", "Where drives began on average. Field position is won by defense, special teams and turnovers."),
      row("Third downs", ...boxPair("thirdDownEff"), "high", "Third downs converted, of those tried."),
      row("Red zone", ...boxPair("redZoneAttempts"), "high", "Touchdowns, of trips inside the opponent's 20."),
      row("Turnovers", awayBox.get("turnovers") ?? "–", homeBox.get("turnovers") ?? "–", num(awayBox.get("turnovers")), num(homeBox.get("turnovers")), "low", "Fumbles lost and interceptions thrown."),
      row("Possession", awayBox.get("possessionTime") ?? "–", homeBox.get("possessionTime") ?? "–", null, null, null, "Time with the ball."),
    ];
    return rows;
  }

  function basketballRows(data, away, home) {
    const box = (team) => {
      const stats = statMap(data, team.id);
      const [fgm, fga] = pair(stats.get("fieldGoalsMade-fieldGoalsAttempted")) ?? [0, 0];
      const [tpm, tpa] = pair(stats.get("threePointFieldGoalsMade-threePointFieldGoalsAttempted")) ?? [0, 0];
      const [ftm, fta] = pair(stats.get("freeThrowsMade-freeThrowsAttempted")) ?? [0, 0];
      const oreb = num(stats.get("offensiveRebounds")) ?? 0;
      const dreb = num(stats.get("defensiveRebounds")) ?? 0;
      const tov = num(stats.get("totalTurnovers")) ?? num(stats.get("turnovers")) ?? 0;
      const points = num(team.score) ?? fgm * 2 + tpm + ftm;
      const possessions = fga - oreb + tov + 0.44 * fta;
      return { stats, fgm, fga, tpm, tpa, ftm, fta, oreb, dreb, tov, points, possessions };
    };
    const a = box(away);
    const h = box(home);
    const both = (get, show) => {
      const [x, y] = [get(a, h), get(h, a)];
      return [show(x), show(y), x, y];
    };
    const per100 = (value) => (value == null ? "–" : Math.round(value).toString());
    return [
      row("Points per 100", ...both((s) => (s.possessions ? (s.points / s.possessions) * 100 : null), per100), "high", "Offensive rating: points scored for every 100 possessions. Pace is taken out, so it says who was really more efficient."),
      row("Effective FG%", ...both((s) => ratio(s.fgm + 0.5 * s.tpm, s.fga), percent), "high", "Field goal percentage with a three counted as one and a half makes."),
      row("True shooting", ...both((s) => ratio(s.points, 2 * (s.fga + 0.44 * s.fta)), percent), "high", "Scoring efficiency with threes and free throws included."),
      row("Turnover rate", ...both((s) => ratio(s.tov, s.possessions), percent), "low", "Turnovers per possession."),
      row("Offensive rebounds", ...both((s, o) => ratio(s.oreb, s.oreb + o.dreb), percent), "high", "The share of their own misses a team got back."),
      row("Free throw rate", ...both((s) => ratio(s.fta, s.fga), percent), "high", "Free throws tried per field goal tried: how often a team got to the line."),
      row("Three-point rate", ...both((s) => ratio(s.tpa, s.fga), percent), null, "The share of shots taken from three."),
      row("Possessions", ...both((s) => s.possessions, (value) => (value ? Math.round(value).toString() : "–")), null, "An estimate of each team's possessions: the game's pace."),
      ...["pointsInPaint", "fastBreakPoints", "largestLead", "leadChanges"].map((name) => statRow(data, away, home, name, "high")),
    ].filter(Boolean);
  }

  function hockeyRows(data, away, home) {
    const box = (team) => {
      const stats = statMap(data, team.id);
      return { stats, shots: num(stats.get("shotsTotal")) ?? 0, goals: num(team.score) ?? 0 };
    };
    const a = box(away);
    const h = box(home);
    const both = (get, show) => {
      const [x, y] = [get(a, h), get(h, a)];
      return [show(x), show(y), x, y];
    };
    const powerPlay = (s) => {
      const goals = num(s.stats.get("powerPlayGoals"));
      const chances = num(s.stats.get("powerPlayOpportunities"));
      return goals == null || chances == null ? null : [goals, chances];
    };
    const [ppa, pph] = [powerPlay(a), powerPlay(h)];
    return [
      row("Shot share", ...both((s, o) => ratio(s.shots, s.shots + o.shots), percent), "high", "A team's share of the shots on goal in the game: who had the puck going the right way."),
      row("Shooting %", ...both((s) => ratio(s.goals, s.shots), percent), "high", "Goals per shot on goal."),
      row("Save %", ...both((s, o) => (o.shots ? 1 - o.goals / o.shots : null), (value) => (value == null ? "–" : value.toFixed(3).replace(/^0/, ""))), "high", "The share of the opponent's shots the goalie stopped."),
      row("Power play", ppa ? `${ppa[0]} of ${ppa[1]}` : "–", pph ? `${pph[0]} of ${pph[1]}` : "–", ppa ? ratio(...ppa) : null, pph ? ratio(...pph) : null, "high", "Goals scored with the extra man, of the chances."),
      ...["faceoffPercent", "hits", "blockedShots", "takeaways", "giveaways", "penaltyMinutes"].map((name) => statRow(data, away, home, name, /giveaways|penalty/i.test(name) ? "low" : "high")),
    ].filter(Boolean);
  }

  function statRow(data, away, home, name, better) {
    const team = (data.teams ?? []).find((entry) => entry.id === away.id) ?? data.teams?.[0];
    const label = team?.stats?.find((stat) => stat.name === name)?.label;
    if (!label) return null;
    const [x, y] = [statMap(data, away.id).get(name), statMap(data, home.id).get(name)];
    return row(label, x ?? "–", y ?? "–", better, null);
  }

  // Every box score figure, as ESPN gives it.
  function boxRows(data, away, home) {
    const awayStats = (data.teams ?? []).find((entry) => entry.id === away.id)?.stats ?? [];
    const homeBox = statMap(data, home.id);
    const seen = new Set();
    return awayStats
      .filter((stat) => stat.label && stat.value != null && !seen.has(stat.name) && seen.add(stat.name))
      .map((stat) => row(stat.label, stat.value ?? "–", homeBox.get(stat.name) ?? "–", null, null));
  }

  function advancedRows(sport, data, away, home) {
    if (sport === "football") return footballRows(data, away, home);
    if (sport === "basketball") return basketballRows(data, away, home);
    if (sport === "hockey") return hockeyRows(data, away, home);
    return [];
  }

  // ---- Drawing a comparison row ----

  function compareRow(entry, away, home, onTap) {
    const node = element(onTap ? "button" : "div", "gs-row");
    if (onTap) {
      node.type = "button";
      node.addEventListener("click", onTap);
    }
    const { awayValue: x, homeValue: y, better } = entry;
    const known = Number.isFinite(x) && Number.isFinite(y);
    const awayWins = known && better && x !== y && (better === "high" ? x > y : x < y);
    const homeWins = known && better && x !== y && !awayWins;
    node.append(
      element("span", awayWins ? "gs-val gs-ahead" : "gs-val", entry.away),
      element("span", "gs-label", entry.label),
      element("span", homeWins ? "gs-val gs-right gs-ahead" : "gs-val gs-right", entry.home)
    );
    if (known && x >= 0 && y >= 0 && x + y > 0) {
      const bar = element("div", "gs-bar");
      const left = element("span", awayWins ? "gs-fill gs-fill-ahead" : "gs-fill");
      const right = element("span", homeWins ? "gs-fill gs-fill-ahead" : "gs-fill");
      const share = Math.round((x / (x + y)) * 100);
      left.style.flexBasis = `${share}%`;
      right.style.flexBasis = `${100 - share}%`;
      bar.append(left, right);
      node.append(bar);
    }
    return node;
  }

  function teamsHeader(away, home) {
    const head = element("div", "gs-teams");
    const side = (team, right) => {
      const node = element("span", right ? "gs-team gs-right" : "gs-team");
      if (team.logo) node.append(badge(team.logo, 48));
      node.append(element("span", "", team.abbr ?? ""));
      return node;
    };
    head.append(side(away, false), side(home, true));
    return head;
  }

  // ---- The widgets ----

  registerWidget("game-pick", {
    name: "Game: score and choice",
    description: "The score of the game the dashboard follows, and every game on the scoreboards to choose from.",
    accent: "var(--green)",
    title: "Game",
    size: [4, 3],
    settings: [],
    styles: `${SHARED_STYLES}
      .gs-score { display: flex; flex-direction: column; gap: 0.35rem; height: 100%; justify-content: center; }
      .gs-side { display: flex; align-items: center; gap: 0.6rem; font-size: max(1rem, min(16cqh, 8cqw)); }
      .gs-side .gs-badge { width: 1.3em; height: 1.3em; object-fit: contain; }
      .gs-side .gs-name { flex: 1; font-weight: 600; }
      .gs-side .gs-record { color: var(--muted); font-size: 0.6em; flex: 1; }
      .gs-side .gs-points { font-variant-numeric: tabular-nums; font-weight: 600; }
      .gs-side.gs-trail .gs-points { color: var(--muted); }
      .gs-status { font-size: max(0.85rem, min(9cqh, 4.5cqw)); color: var(--muted); }
      .gs-status.gs-live { color: var(--green); }
      .gs-big .gs-side { font-size: 2.2rem; }
      .gs-big .gs-status { font-size: 1.1rem; margin-bottom: 0.6rem; }
      .gs-next { display: flex; align-items: center; gap: 0.4rem; color: var(--muted); font-size: max(0.8rem, min(8cqh, 4cqw)); border-top: 1px solid var(--line); padding-top: 0.4rem; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .gs-big .gs-next { font-size: 1rem; }
      .widget.maximized .gs-pick .list-row { padding-left: 1rem; padding-right: 1rem; align-items: center; }
      .widget.maximized .gs-pick .list-row.picked { border-radius: 0 0.5rem 0.5rem 0; }
      .gs-big .gs-next { margin-bottom: 1rem; }
      .gs-next span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .gs-next svg { flex: none; }
    `,
    render(context) {
      const { body, refresh, maximized, number, pick, picked, notice, setTitle } = context;
      let lastTotal = null;
      let league = null;
      refresh(30, async () => {
        const { game, data, home, away, state } = await gameData(context);
        setTitle(game.label);
        const total = (num(home.score) ?? 0) + (num(away.score) ?? 0);
        if (state === "in" && lastTotal !== null && total > lastTotal) notice();
        lastTotal = total;

        const score = element("div", maximized ? "gs-score gs-big" : "gs-score");
        for (const team of [away, home]) {
          const other = team === away ? home : away;
          const trailing = state === "post" && (num(team.score) ?? 0) < (num(other.score) ?? 0);
          const line = element("div", trailing ? "gs-side gs-trail" : "gs-side");
          if (team.logo) line.append(badge(team.logo, 64));
          const rank = num(team.rank);
          line.append(element("span", "gs-name", `${rank && rank <= 25 ? `${rank} ` : ""}${team.abbr ?? team.name}`));
          if (team.record) line.append(element("span", "gs-record", team.record));
          if (state !== "pre") {
            const points = element("span", "gs-points");
            const value = num(team.score);
            if (value !== null) points.append(number(`gs:${game.id}:${team.home}`, value, { flash: state === "in" }));
            line.append(points);
          }
          score.append(line);
        }
        const status = [statusText(data)];
        if (state === "pre" && data.line?.spread) status.push(`${data.line.spread}${data.line.total ? ` · O/U ${data.line.total}` : ""}`);
        score.append(element("div", state === "in" ? "gs-status gs-live" : "gs-status", status.join(" · ")));

        // With nothing live, a line about what starts next.
        const games = await allGames(context.load);
        const next = state === "in" || games.some((item) => stateOf(item) === "in") ? null : nextUp(games);
        if (next && next.event.id !== game.id) {
          const line = element("div", "gs-next");
          line.append(icon("clock"), element("span", "", `Next: ${matchupName(next.event)}, ${timeFormat.format(new Date(next.event.date))}${next.source !== game.source ? ` · ${next.label}` : ""}`));
          score.append(line);
        }

        if (!maximized) return body.replaceChildren(score);

        // The study: the game's figures, then every game to choose from.
        const wrap = element("div", "gs-pick");
        wrap.append(
          score,
          facts([
            ["Where", data.venue],
            ["Line", data.line?.spread],
            ["Total", data.line?.total],
            ["ESPN's pick", data.predictor?.home ? `${home.abbr} ${tenth(num(data.predictor.home))}%` : undefined],
          ])
        );
        picked("gs-pick-league");
        const recent = await recentGames(context.load);
        games.push(...recent.filter((item) => !games.some((other) => other.event.id === item.event.id)));
        const leagues = LEAGUES.filter(([source]) => games.some((item) => item.source === source));
        league = league && leagues.some(([source]) => source === league) ? league : game.source;
        wrap.append(element("div", "gs-section", "Choose a game"));
        wrap.append(
          choice(
            leagues.map(([source, , , label]) => [source, label]),
            league,
            (value) => {
              league = value;
              pick("gs-pick-league", value);
            }
          )
        );
        const list = games
          .filter((item) => item.source === league)
          .sort((a, b) => (STATE_ORDER[stateOf(a)] ?? 3) - (STATE_ORDER[stateOf(b)] ?? 3) || interest(a.event) - interest(b.event) || Date.parse(a.event.date) - Date.parse(b.event.date));
        for (const item of list) {
          const sides = item.event.competitions?.[0]?.competitors ?? [];
          const awaySide = sides.find((side) => side.homeAway === "away") ?? sides[0];
          const homeSide = sides.find((side) => side.homeAway === "home") ?? sides[1];
          const itemState = stateOf(item);
          const name = (side) => `${rankOf(side) ? `${rankOf(side)} ` : ""}${side?.team?.abbreviation ?? ""}`;
          const label = itemState === "pre" ? `${name(awaySide)} at ${name(homeSide)}` : `${name(awaySide)} ${awaySide?.score ?? ""}, ${name(homeSide)} ${homeSide?.score ?? ""}`;
          const when = itemState === "pre" ? timeFormat.format(new Date(item.event.date)) : item.event.status?.type?.shortDetail ?? "";
          const entry = listRow({
            figure: itemState === "in" ? icon("radio") : itemState === "post" ? icon("flag") : icon("clock"),
            main: label,
            aside: when,
            onTap: () => {
              pick("league", item.source);
              pick("event", item.event.id);
            },
          });
          if (item.event.id === game.id) entry.classList.add("picked");
          if (itemState === "in") entry.classList.add("gs-live");
          wrap.append(entry);
        }
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("game-flow", {
    name: "Game: win probability",
    description: "Each team's chance of winning after every play, or the score margin where none is given, and the plays that swung it.",
    accent: "var(--blue)",
    title: "Win probability",
    size: [8, 3],
    settings: [],
    styles: `${SHARED_STYLES}
      .gs-flow-top { display: flex; align-items: baseline; gap: 0.6rem; }
      .gs-flow-figure { font-size: max(1.2rem, min(22cqh, 9cqw)); font-weight: 600; line-height: 1; }
      .gs-flow-word { color: var(--muted); font-size: max(0.8rem, min(8cqh, 3.5cqw)); }
    `,
    render(context) {
      const { body, refresh, maximized, chart, detail, number } = context;
      refresh(30, async () => {
        const { game, data, home, away, state } = await gameData(context);
        const plays = timeline(data);
        const withChance = plays.filter((play) => play.chance != null);
        const wrap = element("div", "gs-wrap");
        const top = element("div", "gs-flow-top");

        if (withChance.length > 1) {
          const now = withChance[withChance.length - 1].chance;
          const leader = now >= 0.5 ? home : away;
          const share = Math.round((now >= 0.5 ? now : 1 - now) * 1000) / 10;
          const figure = element("span", "gs-flow-figure");
          figure.append(`${leader.abbr} `, number(`gs-wp:${game.id}`, share, { format: { maximumFractionDigits: 1 }, flash: state === "in" }), "%");
          top.append(figure, element("span", "gs-flow-word", state === "post" ? "at the end" : "to win, by ESPN's model"));
          wrap.append(top);
          wrap.append(
            element("div", maximized ? "gs-maxchart" : "gs-chart"),
          );
          wrap.lastChild.append(
            chart(`gs-wp-chart:${game.id}`, {
              x: withChance.map((play) => play.x),
              axes: maximized,
              range: [0, 100],
              series: [
                { label: `${home.abbr} to win`, values: withChance.map((play) => Math.round(play.chance * 1000) / 10), colour: "blue", fill: true, unit: "%" },
                { label: "Even", values: withChance.map(() => 50), colour: "overlay" },
              ],
            })
          );
        } else if (plays.length > 1 && state !== "pre") {
          const margin = plays.map((play) => (play.home ?? 0) - (play.away ?? 0));
          const last = margin[margin.length - 1];
          top.append(element("span", "gs-flow-figure", last === 0 ? "Level" : `${last > 0 ? home.abbr : away.abbr} by ${Math.abs(last)}`), element("span", "gs-flow-word", `${home.abbr}'s lead through the game; ESPN gives no win probability for this sport`));
          wrap.append(top, element("div", maximized ? "gs-maxchart" : "gs-chart"));
          wrap.lastChild.append(
            chart(`gs-margin:${game.id}`, {
              x: plays.map((play) => play.x),
              axes: maximized,
              measure: `${home.abbr}'s lead`,
              zero: true,
              series: [
                { label: `${home.abbr} lead`, values: margin, colour: "blue", fill: true },
                { label: "Level", values: margin.map(() => 0), colour: "overlay" },
              ],
            })
          );
        } else {
          const projected = num(data.predictor?.home);
          if (projected !== null) {
            const leader = projected >= 50 ? home : away;
            top.append(element("span", "gs-flow-figure", `${leader.abbr} ${tenth(projected >= 50 ? projected : 100 - projected)}%`), element("span", "gs-flow-word", "ESPN's chance before the start"));
            wrap.append(top);
          }
          wrap.append(message(state === "pre" ? `It starts ${statusText(data)}. The line will fill in from the first play.` : "No plays yet."));
          return body.replaceChildren(wrap);
        }

        if (maximized) {
          // The plays that moved it most.
          const swings = [];
          for (let at = 1; at < withChance.length; at += 1) {
            swings.push({ play: withChance[at], change: withChance[at].chance - withChance[at - 1].chance });
          }
          const biggest = swings.sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 10);
          const scoring = plays.filter((play) => play.scoring).reverse();
          wrap.append(element("div", "gs-section", biggest.length ? "The plays that swung it" : "Scoring"));
          for (const { play, change } of biggest.length ? biggest : scoring.map((play) => ({ play, change: null }))) {
            const toward = change == null ? "" : `${change > 0 ? home.abbr : away.abbr} +${Math.round(Math.abs(change) * 100)}%`;
            wrap.append(
              listRow({
                figure: toward || `${play.away ?? ""}-${play.home ?? ""}`,
                main: play.text ?? play.type ?? "",
                aside: `${periodLabel(game.sport, play.q)} ${play.clock ?? ""}`,
                onTap: () => detail(play.type ?? "Play", (content) => playPage(content, play, game, away, home, change)),
              })
            );
          }
        }
        body.replaceChildren(wrap);
      });
    },
  });

  function playPage(content, play, game, away, home, change) {
    content.append(
      element("p", "", play.text ?? ""),
      facts([
        ["When", `${periodLabel(game.sport, play.q)} ${play.clock ?? ""}`],
        ["Score", `${away.abbr} ${play.away ?? "–"}, ${home.abbr} ${play.home ?? "–"}`],
        ["Down", play.down ? `${["1st", "2nd", "3rd", "4th"][play.down - 1]} and ${play.dist}` : undefined],
        ["Yards", play.yds != null && play.down ? String(play.yds) : undefined],
        ["Success", play.down && (isPass(play.type) || isRush(play.type)) ? (succeeded(play) ? "Yes" : "No") : undefined],
        ["Win chance after", play.chance != null ? `${home.abbr} ${tenth(play.chance * 100)}%` : undefined],
        ["Swing", change != null ? `${change > 0 ? home.abbr : away.abbr} +${tenth(Math.abs(change) * 100)}%` : undefined],
      ])
    );
  }

  registerWidget("game-compare", {
    name: "Game: head to head",
    description: "The two teams side by side on advanced measures worked out from the plays and the box score, then every box score figure.",
    accent: "var(--mauve)",
    title: "Head to head",
    size: [5, 5],
    settings: [],
    styles: `${SHARED_STYLES}
      .gs-teams { display: flex; justify-content: space-between; font-weight: 600; margin-bottom: 0.3rem; }
      .gs-team { display: flex; align-items: center; gap: 0.4rem; }
      .gs-team .gs-badge { width: 1.4em; height: 1.4em; object-fit: contain; }
      .gs-row { display: grid; grid-template-columns: 1fr 2fr 1fr; align-items: center; gap: 0.15rem 0.4rem; width: 100%; padding: 0.35rem 0; border: 0; border-bottom: 1px solid var(--line); background: none; color: var(--text); font: inherit; text-align: left; }
      button.gs-row { cursor: pointer; }
      .gs-label { text-align: center; color: var(--muted); font-size: max(0.8rem, 0.85em); }
      .gs-val { font-variant-numeric: tabular-nums; font-weight: 500; }
      .gs-right { text-align: right; justify-content: flex-end; }
      .gs-ahead { color: var(--accent); font-weight: 700; }
      .gs-bar { grid-column: 1 / -1; display: flex; gap: 3px; height: 4px; }
      .gs-fill { background: var(--overlay); border-radius: 2px; }
      .gs-fill-ahead { background: var(--accent); }
    `,
    render(context) {
      const { body, refresh, maximized, detail } = context;
      refresh(30, async () => {
        const { game, data, home, away, state } = await gameData(context);
        if (state === "pre") return body.replaceChildren(message(`Nothing to compare until it starts, ${statusText(data)}.`));
        const rows = advancedRows(game.sport, data, away, home);
        const wrap = element("div", "gs-compare");
        wrap.append(teamsHeader(away, home));
        const open = (entry) =>
          maximized
            ? () =>
                detail(entry.label, (content) => {
                  if (entry.about) content.append(element("p", "", entry.about));
                  content.append(facts([[away.abbr, entry.away], [home.abbr, entry.home]]));
                })
            : null;
        for (const entry of rows) wrap.append(compareRow(entry, away, home, open(entry)));
        if (maximized || !rows.length) {
          if (rows.length) wrap.append(element("div", "gs-section", "Box score"));
          for (const entry of boxRows(data, away, home)) wrap.append(compareRow(entry, away, home, open(entry)));
        }
        if (wrap.childElementCount <= 1) return body.replaceChildren(message("ESPN has no team figures for this game yet."));
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("game-plays", {
    name: "Game: plays",
    description: "Every drive (in football) or play of the game, newest first; tap one for what happened.",
    accent: "var(--peach)",
    title: "Plays",
    size: [4, 5],
    settings: [],
    styles: `${SHARED_STYLES}
      .gs-plays .list-row.gs-score-row .grow { color: var(--accent); }
      .gs-plays .list-row.gs-live .figure { color: var(--green); }
      .gs-mark-yes { color: var(--green); }
      .gs-mark-no { color: var(--muted); }
    `,
    render(context) {
      const { body, refresh, maximized, detail } = context;
      let show = "all";
      refresh(30, async () => {
        const { game, data, home, away, state } = await gameData(context);
        const wrap = element("div", "gs-plays");
        const limit = maximized ? 300 : 30;
        const drives = game.sport === "football" ? drivesOf(data) : [];
        if (drives.length) {
          context.setTitle("Drives");
          for (const drive of [...drives].reverse().slice(0, limit)) {
            const entry = listRow({
              figure: drive.abbr ?? "",
              main: `${drive.live ? "On the field" : drive.result ?? ""} · ${drive.desc ?? ""}`,
              aside: `${periodLabel("football", drive.q)} ${drive.clock ?? ""}`,
              onTap: maximized ? () => detail(`${drive.abbr ?? ""} drive`, (content) => drivePage(content, drive, game, away, home), { live: !!drive.live }) : undefined,
            });
            if (drive.score) entry.classList.add("gs-score-row");
            if (drive.live) entry.classList.add("gs-live");
            wrap.append(entry);
          }
          return body.replaceChildren(wrap);
        }
        const plays = timeline(data);
        if (!plays.length) return body.replaceChildren(message(state === "pre" ? `The plays will appear from the start, ${statusText(data)}.` : "ESPN has no plays for this game."));
        context.setTitle("Plays");
        if (maximized) wrap.append(choice([["all", "Every play"], ["scoring", "Scoring"]], show, (value) => { show = value; context.pick("gs-plays-show", value); }));
        context.picked("gs-plays-show");
        const shown = (show === "scoring" ? plays.filter((play) => play.scoring) : plays).reverse().slice(0, limit);
        const teams = new Map([[home.id, home.abbr], [away.id, away.abbr]]);
        for (const play of shown) {
          const entry = listRow({
            figure: `${periodLabel(game.sport, play.q)} ${play.clock ?? ""}`,
            main: `${teams.get(play.team) ? `${teams.get(play.team)} · ` : ""}${play.text ?? play.type ?? ""}`,
            aside: play.scoring ? `${play.away ?? ""}-${play.home ?? ""}` : undefined,
            onTap: maximized ? () => detail(play.type ?? "Play", (content) => playPage(content, play, game, away, home, null)) : undefined,
          });
          if (play.scoring) entry.classList.add("gs-score-row");
          wrap.append(entry);
        }
        body.replaceChildren(wrap);
      });
    },
  });

  function drivePage(content, drive, game, away, home) {
    const list = drive.list ?? [];
    const scrimmage = list.filter((play) => (isPass(play.type) || isRush(play.type)) && play.down >= 1);
    const wins = scrimmage.filter(succeeded).length;
    content.append(
      facts([
        ["Result", drive.live ? "Still going" : drive.result],
        ["Plays", drive.plays != null ? String(drive.plays) : undefined],
        ["Yards", drive.yards != null ? String(drive.yards) : undefined],
        ["Time", drive.time],
        ["Started", drive.start],
        ["Success rate", scrimmage.length ? `${percent(wins / scrimmage.length)} (${wins} of ${scrimmage.length})` : undefined],
      ])
    );
    for (const play of list) {
      const counted = (isPass(play.type) || isRush(play.type)) && play.down >= 1;
      const mark = counted ? element("span", succeeded(play) ? "gs-mark-yes" : "gs-mark-no") : "";
      if (mark) mark.append(icon(succeeded(play) ? "check" : "minus"));
      content.append(
        listRow({
          figure: play.down ? `${["1st", "2nd", "3rd", "4th"][play.down - 1]} & ${play.dist}` : play.type ?? "",
          main: play.text ?? "",
          aside: mark || undefined,
          clamp: false,
        })
      );
    }
  }

  // ---- One player: this game, measures worked out from it, and their season ----

  // A figure from a player's line, by the column's label ("PTS", "C/ATT").
  function lineStat(entry, athlete, ...labels) {
    const at = (entry?.labels ?? []).findIndex((label) => labels.includes(String(label).toUpperCase()));
    return at < 0 ? null : athlete?.stats?.[at] ?? null;
  }
  const sumOf = (entry, ...labels) => (entry?.athletes ?? []).reduce((sum, other) => sum + (num(lineStat(entry, other, ...labels)) ?? 0), 0);
  const minutesOf = (text) => {
    const [m, s] = String(text ?? "").split(":").map(Number);
    return Number.isFinite(m) ? m + (Number.isFinite(s) ? s / 60 : 0) : null;
  };
  const fixed = (value, digits = 1) => (value == null || !Number.isFinite(value) ? undefined : value.toFixed(digits));
  const share = (value) => (value == null || !Number.isFinite(value) ? undefined : percent(value));
  const signed = (value) => (value == null || !Number.isFinite(value) ? undefined : `${value > 0 ? "+" : ""}${value}`);

  // Measures worked out from one line of the box score, sport by sport, each
  // with a word on what it means. Shares are of the player's own team.
  function playerMeasures(sport, entry, athlete) {
    const get = (...labels) => lineStat(entry, athlete, ...labels);
    const out = [];
    const add = (label, value, about) => value !== undefined && out.push([label, value, about]);
    if (sport === "basketball") {
      const [fgm, fga] = pair(get("FG")) ?? [0, 0];
      const [tpm] = pair(get("3PT")) ?? [0];
      const [, fta] = pair(get("FT")) ?? [0, 0];
      const pts = num(get("PTS")) ?? 0;
      const tov = num(get("TO")) ?? 0;
      const min = num(get("MIN"));
      const plays = fga + 0.44 * fta + tov;
      const teamPlays = (entry.athletes ?? []).reduce((sum, other) => {
        const [, a] = pair(lineStat(entry, other, "FG")) ?? [0, 0];
        const [, f] = pair(lineStat(entry, other, "FT")) ?? [0, 0];
        return sum + a + 0.44 * f + (num(lineStat(entry, other, "TO")) ?? 0);
      }, 0);
      add("True shooting", share(ratio(pts, 2 * (fga + 0.44 * fta))), "Scoring efficiency with threes and free throws counted. Around 55 to 58% is usual for a good scorer.");
      add("Effective FG%", share(ratio(fgm + 0.5 * tpm, fga)), "Field goals with a three counted as one and a half.");
      add("Usage", share(ratio(plays, teamPlays)), "The share of the team's shots, free throws and turnovers that were this player's while the game went on.");
      add("Points per shot", fixed(ratio(pts, fga + 0.44 * fta), 2), "Points for every shot or trip to the line.");
      add("Assists per turnover", fixed(ratio(num(get("AST")) ?? 0, tov)), "How carefully the ball was used.");
      add("Points per 36 minutes", fixed(min ? (pts / min) * 36 : null), "Scoring at the pace of a starter's minutes.");
      add("Rebounds per 36 minutes", fixed(min ? ((num(get("REB")) ?? 0) / min) * 36 : null), "");
      add("Plus-minus", signed(num(get("+/-"))), "The score while this player was on the floor.");
    } else if (sport === "football") {
      const name = String(entry.name ?? "").toLowerCase();
      if (name === "passing") {
        const [cmp, att] = pair(get("C/ATT")) ?? [0, 0];
        const [sacks, sackYards] = pair(get("SACKS")) ?? [0, 0];
        const yds = num(get("YDS")) ?? 0;
        const td = num(get("TD")) ?? 0;
        const int = num(get("INT")) ?? 0;
        add("Completion rate", share(ratio(cmp, att)), "");
        add("Yards per attempt", fixed(ratio(yds, att)), "");
        add("Adjusted net yards per attempt", fixed(ratio(yds + 20 * td - 45 * int - sackYards, att + sacks)), "Yards per dropback with a touchdown worth 20 yards, an interception costing 45 and sacks taken off. The best single figure for a passer.");
        add("Sack rate", share(ratio(sacks, att + sacks)), "Sacks per dropback.");
        add("Touchdown rate", share(ratio(td, att)), "");
      } else if (name === "rushing") {
        const car = num(get("CAR")) ?? 0;
        const yds = num(get("YDS")) ?? 0;
        const long = num(get("LONG")) ?? 0;
        add("Yards per carry", fixed(ratio(yds, car)), "");
        add("Without the longest run", fixed(car > 1 ? (yds - long) / (car - 1) : null), "Yards per carry with the longest left out: how steady the running was.");
        add("Share of carries", share(ratio(car, sumOf(entry, "CAR"))), "Of the team's runs.");
      } else if (name === "receiving") {
        const rec = num(get("REC")) ?? 0;
        const yds = num(get("YDS")) ?? 0;
        const targets = num(get("TGTS", "TAR", "TGT"));
        add("Catch rate", share(targets ? rec / targets : null), "Catches of the passes thrown to this player.");
        add("Yards per target", fixed(targets ? yds / targets : null), "The best simple measure of a receiver.");
        add("Yards per catch", fixed(ratio(yds, rec)), "");
        add("Target share", share(targets ? ratio(targets, sumOf(entry, "TGTS", "TAR", "TGT")) : null), "Of the team's passes thrown to a receiver.");
        add("Share of receiving yards", share(ratio(yds, sumOf(entry, "YDS"))), "");
      }
    } else if (sport === "hockey") {
      const goals = num(get("G")) ?? 0;
      const assists = num(get("A")) ?? 0;
      const shots = num(get("S", "SOG")) ?? 0;
      const toi = minutesOf(get("TOI"));
      const [won, lost] = [num(get("FW")), num(get("FL"))];
      add("Points", String(goals + assists), "Goals and assists.");
      add("Shooting %", share(shots ? goals / shots : null), "");
      add("Points per 60", fixed(toi ? ((goals + assists) / toi) * 60 : null), "Points for every hour on the ice.");
      add("Shots per 60", fixed(toi ? (shots / toi) * 60 : null), "");
      add("Share of team shots", share(ratio(shots, sumOf(entry, "S", "SOG"))), "");
      add("Faceoffs won", won != null && won + lost > 0 ? `${percent(won / (won + lost))} (${won} of ${won + lost})` : undefined, "");
      add("Plus-minus", signed(num(get("+/-"))), "");
    }
    return out;
  }

  // Lower is better for these; for the rest, higher.
  const LOWER_BETTER = /^(TO|INT|PF|PIM|GA|FL|GV|SACK|SACKS|FUM|LOST|ER|BB)$/;

  // The columns of a player's season log that go with one group of the box
  // score: in football the log has a run of columns for passing, rushing and
  // so on; elsewhere it is one set.
  function logColumns(log, groupName) {
    const labels = log.labels ?? [];
    let from = 0;
    let to = labels.length;
    if (log.groups?.length > 1) {
      let at = 0;
      for (const group of log.groups) {
        if (String(group.name).toLowerCase() === String(groupName ?? "").toLowerCase()) {
          from = at;
          to = at + group.count;
        }
        at += group.count;
      }
    }
    const columns = [];
    for (let at = from; at < to; at += 1) columns.push({ at, label: labels[at], long: log.long?.[at] ?? labels[at] });
    return columns;
  }

  // Each of the player's games this season, oldest first, with when and who.
  function seasonGames(log) {
    const about = new Map((log.events ?? []).map((event) => [event.id, event]));
    return (log.games ?? [])
      .map((game) => ({ ...game, event: about.get(game.id) }))
      .filter((game) => game.event?.date)
      .sort((a, b) => Date.parse(a.event.date) - Date.parse(b.event.date));
  }

  // Which figure each player's season chart is showing, by player and group,
  // for as long as the display is open.
  const trendShown = new Map();

  const average = (values) => {
    const known = values.filter((value) => value != null && Number.isFinite(value));
    return known.length ? known.reduce((sum, value) => sum + value, 0) / known.length : null;
  };

  const PLAYER_STYLES = `
    .gs-vs { display: grid; grid-template-columns: 1fr auto auto; gap: 0; align-items: baseline; font-variant-numeric: tabular-nums; }
    .gs-vs-head { color: var(--muted); font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.05em; }
    .gs-vs-label { color: var(--muted); padding: 0.3rem 0; border-bottom: 1px solid var(--line); }
    .gs-vs-head { padding-left: 1.5rem; text-align: right; }
    .gs-vs-value { font-weight: 600; text-align: right; padding: 0.3rem 0 0.3rem 1.5rem; border-bottom: 1px solid var(--line); }
    .gs-vs-avg { color: var(--muted); text-align: right; padding: 0.3rem 0 0.3rem 1.5rem; border-bottom: 1px solid var(--line); }
    .gs-vs-up { color: var(--green); }
    .gs-vs-down { color: var(--red); }
    .gs-ptrend .kit-chart { height: 240px; margin-top: 0.4rem; }
    .gs-measure { display: flex; flex-direction: column; min-width: 0; }
    .gs-measure small { color: var(--muted); font-size: 0.85em; }
  `;

  async function playerPage(content, close, context, game, box, athlete, live) {
    const { load, chart, pick } = context;
    const lines = (box.groups ?? [])
      .map((group) => ({ group, line: (group.athletes ?? []).find((other) => (athlete.id && other.id === athlete.id) || other.name === athlete.name) }))
      .filter((found) => found.line);
    const log = athlete.id ? await load("player_log", { sport: game.sport, league: game.league, athlete: athlete.id }).catch(() => null) : null;
    const past = log?.games?.length ? seasonGames(log).filter((entry) => entry.id !== game.id) : [];
    content.append(
      facts([
        ["Team", box.abbr],
        ["Position", athlete.pos],
        ["Number", athlete.jersey ? `#${athlete.jersey}` : undefined],
        ["Games this season", past.length ? String(past.length) : undefined],
      ])
    );

    for (const { group, line } of lines) {
      const title = group.name ? `${group.name[0].toUpperCase()}${group.name.slice(1)}` : "This game";
      content.append(element("div", "gs-section", lines.length > 1 ? `${title}, this game` : "This game"));
      // Each figure of the line beside the player's average this season.
      const columns = log ? logColumns(log, group.name) : [];
      const table = element("div", "gs-vs");
      table.append(element("span", "gs-vs-head", ""), element("span", "gs-vs-head", live ? "So far" : "Game"), element("span", "gs-vs-head", past.length ? "Season avg" : ""));
      (group.labels ?? []).forEach((label, at) => {
        const value = line.stats?.[at];
        const column = columns.find((entry) => String(entry.label).toUpperCase() === String(label).toUpperCase());
        let mean = null;
        let shown = "";
        if (column && !String(label).includes("%")) {
          // "8-13" figures (made and tried) are averaged part by part.
          const pairs = past.map((entry) => pair(entry.stats?.[column.at])).filter(Boolean);
          if (pairs.length && pair(value)) {
            shown = `${tenth(average(pairs.map((p) => p[0])))}-${tenth(average(pairs.map((p) => p[1])))}`;
          } else {
            mean = average(past.map((entry) => num(entry.stats?.[column.at])));
            shown = mean == null ? "" : tenth(mean);
          }
        }
        const now = num(value);
        let tone = "";
        // While the game is on, its figures are not yet a whole game's, so
        // they are not marked better or worse than usual.
        if (!live && mean != null && now != null && Math.abs(now - mean) > Math.max(0.05 * Math.abs(mean), 0.05)) {
          const better = LOWER_BETTER.test(String(label).toUpperCase()) ? now < mean : now > mean;
          tone = better ? " gs-vs-up" : " gs-vs-down";
        }
        table.append(element("span", "gs-vs-label", column?.long ? column.long.replace(/\s*Made\s*-\s*Attempted$/i, "") : label), element("span", `gs-vs-value${tone}`, value ?? "–"), element("span", "gs-vs-avg", shown));
      });
      content.append(table);
      const measures = playerMeasures(game.sport, group, line);
      if (measures.length) {
        content.append(element("div", "gs-section", "Worked out"));
        for (const [label, value, about] of measures) {
          const main = element("div", "gs-measure");
          main.append(element("span", "", label));
          if (about) main.append(element("small", "", about));
          content.append(listRow({ main, aside: value, clamp: false }));
        }
      }
    }

    if (!past.length) {
      content.append(element("p", "gs-muted", log ? "ESPN has no other games for this player this season." : "ESPN keeps no season log for this player's league."));
      return;
    }

    // The season game by game, one figure at a time, with its average.
    const columns = logColumns(log, lines[0]?.group?.name).filter((column) => past.some((entry) => num(entry.stats?.[column.at]) != null) && !/%|LNG|LONG/.test(String(column.label)));
    const preferred = ["PTS", "YDS", "G", "P", "H", "REC"].map((label) => columns.find((column) => column.label === label)).find(Boolean) ?? columns[0];
    if (columns.length && preferred) {
      // The figure chosen is kept outside the page, because a live game's
      // page is built again with each new score and would otherwise go back
      // to the first figure, taking the chart with it.
      const trendKey = `${athlete.id}:${lines[0]?.group?.name ?? ""}`;
      const trend = element("div", "gs-ptrend");
      const drawTrend = () => {
        const column = columns.find((entry) => entry.at === trendShown.get(trendKey)) ?? preferred;
        const values = past.map((entry) => num(entry.stats?.[column.at]));
        const mean = average(values);
        trend.replaceChildren(
          element("div", "gs-section", `${column.long}, game by game`),
          choice([preferred, ...columns.filter((entry) => entry !== preferred)].slice(0, 6).map((entry) => [entry.at, entry.label]), column.at, (value) => {
            trendShown.set(trendKey, Number(value));
            drawTrend();
          }),
          chart(`gs-player:${athlete.id}`, {
            x: past.map((entry) => Math.floor(Date.parse(entry.event.date) / 1000)),
            axes: true,
            measure: column.long,
            zero: true,
            series: [
              { label: column.long, values, colour: "yellow", fill: true, dots: true },
              { label: "Season average", values: values.map(() => (mean == null ? null : Math.round(mean * 10) / 10)), colour: "overlay" },
            ],
          })
        );
      };
      drawTrend();
      content.append(trend);
    }

    // The last games, newest first; a tap opens that game on the dashboard.
    content.append(element("div", "gs-section", "Recent games"));
    const shown = logColumns(log, lines[0]?.group?.name).slice(0, 4);
    for (const entry of [...past].reverse().slice(0, 10)) {
      const when = new Date(entry.event.date).toLocaleDateString([], { month: "short", day: "numeric" });
      content.append(
        listRow({
          figure: entry.event.result ?? "",
          main: `${when} ${entry.event.at ?? ""} ${entry.event.opp ?? ""}${entry.event.score ? `, ${entry.event.score}` : ""}`,
          aside: shown.map((column) => `${entry.stats?.[column.at] ?? "–"} ${column.label}`).join(" · "),
          onTap: () => {
            close();
            pick("league", game.source);
            pick("event", entry.id);
          },
        })
      );
    }
  }

  registerWidget("game-players", {
    name: "Game: players",
    description: "Each player's line in the game, team by team, from the box score. Tap a player for measures worked out from their line, their season average beside each figure, and their season game by game.",
    accent: "var(--yellow)",
    title: "Players",
    size: [3, 5],
    settings: [],
    styles: `${SHARED_STYLES}${PLAYER_STYLES}
      .gs-players .list-row .aside { font-variant-numeric: tabular-nums; }
      .gs-player { display: flex; flex-direction: column; min-width: 0; }
      .gs-player-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .gs-player-line { color: var(--muted); font-size: 0.85em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-variant-numeric: tabular-nums; }
    `,
    render(context) {
      const { body, refresh, maximized, detail } = context;
      let side = null;
      let group = null;
      refresh(30, async () => {
        const { game, data, home, away, state } = await gameData(context);
        const teams = data.players ?? [];
        if (!teams.some((team) => team.groups?.some((entry) => entry.athletes?.length))) {
          return body.replaceChildren(message(state === "pre" ? "Player lines start with the game." : "ESPN has no player lines for this game."));
        }
        const wrap = element("div", "gs-players");
        const summary = (entry, athlete, count) =>
          (entry.labels ?? [])
            .slice(0, count)
            .map((label, at) => `${athlete.stats?.[at] ?? "–"} ${label}`)
            .join(" · ");
        if (!maximized) {
          // The glance: the first few names in each team's main groups.
          for (const team of [away, home]) {
            const box = teams.find((entry) => entry.id === team.id);
            if (!box) continue;
            wrap.append(element("div", "gs-section", team.abbr));
            for (const entry of (box.groups ?? []).slice(0, game.sport === "football" ? 3 : 1)) {
              for (const athlete of (entry.athletes ?? []).slice(0, game.sport === "football" ? 1 : 5)) {
                const who = element("div", "gs-player");
                const kind = game.sport === "football" && entry.name ? `${entry.name[0].toUpperCase()}${entry.name.slice(1)}: ` : "";
                who.append(element("span", "gs-player-name", `${kind}${athlete.short ?? athlete.name}`), element("span", "gs-player-line", summary(entry, athlete, 3)));
                wrap.append(listRow({ main: who, clamp: false }));
              }
            }
          }
          return body.replaceChildren(wrap);
        }
        side = side && teams.some((team) => team.id === side) ? side : away.id;
        const box = teams.find((team) => team.id === side) ?? teams[0];
        const groups = (box.groups ?? []).filter((entry) => entry.athletes?.length);
        group = groups.some((entry) => entry.name === group) ? group : groups[0]?.name;
        const redraw = () => context.pick("gs-players", `${side}:${group}`);
        context.picked("gs-players");
        wrap.append(
          choice([[away.id, away.abbr], [home.id, home.abbr]], side, (value) => {
            side = value;
            redraw();
          }),
          choice(groups.map((entry) => [entry.name, entry.name ? entry.name[0].toUpperCase() + entry.name.slice(1) : "Players"]), group, (value) => {
            group = value;
            redraw();
          })
        );
        const entry = groups.find((other) => other.name === group);
        for (const athlete of entry?.athletes ?? []) {
          wrap.append(
            listRow({
              figure: athlete.starter ? icon("star") : "",
              main: athlete.name ?? athlete.short,
              aside: summary(entry, athlete, 5),
              onTap: () => detail(athlete.name ?? "Player", (content, close) => playerPage(content, close, context, game, box, athlete, state === "in"), { live: state === "in" }),
            })
          );
        }
        body.replaceChildren(wrap);
      });
    },
  });
}
