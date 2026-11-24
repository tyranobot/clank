"use strict";
// Sleeper fantasy football. The data comes in steps (see the sleeper_*
// sources in config.toml): the NFL week, the user, their league, then that
// league's teams, owners, matchups, activity and bracket, and players and
// their projections one id at a time. NFL game times and clocks come from the
// ESPN scoreboard source, scores_nfl.
//
//   fantasy-matchup     this week's head-to-head, live, with projections
//   fantasy-season      my season week by week
//   fantasy-scoreboard  every game in the league this week
//   fantasy-standings   the table, with the playoff line
//   fantasy-power       all-play power rankings and luck
//   fantasy-activity    adds, drops, waivers and trades
//   fantasy-trending    the players most added or dropped across Sleeper
//   fantasy-bracket     the playoff bracket
//
// Each one filling the screen shows more than its tile, and everything in it
// answers a tap with a page of its own (see "Pages of detail" below): a team
// opens its figures, line-up and season; a game opens both line-ups side by
// side, live; a player opens what is known about him and his season week by
// week; a move opens who and what it involved; a bracket game opens the two
// teams compared and where its winner goes.
{
  const POINTS = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  const SETTINGS = [
    { key: "username", personal: true, label: "Sleeper username", type: "text", default: "", hint: "Blank for the one in the config" },
    { key: "league", personal: true, label: "League", type: "text", default: "", hint: "Part of its name; blank for the first" },
  ];
  const NOT_STARTING = ["BN", "IR", "TAXI"];
  const SLOT_NAMES = { FLEX: "FLX", SUPER_FLEX: "SF", REC_FLEX: "W/T", WRRB_FLEX: "W/R", IDP_FLEX: "IDP" };
  // Where Sleeper and ESPN abbreviate a team differently.
  const ESPN_TEAM = { WAS: "WSH" };
  const dayTime = new Intl.DateTimeFormat([], { weekday: "short", hour: "numeric", minute: "2-digit" });
  const dateTime = new Intl.DateTimeFormat([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const DAY_MS = 86400000;
  const NO_TALLY = { wins: 0, losses: 0, expected: 0, total: 0, games: 0, best: 0 };

  const decimal = (whole, hundredths) => (whole ?? 0) + (hundredths ?? 0) / 100;
  const record = (team) => `${team.wins}-${team.losses}${team.ties ? `-${team.ties}` : ""}`;
  const signed = (value, digits = 1) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;
  const compact = new Intl.NumberFormat([], { notation: "compact", maximumFractionDigits: 1 });
  const ordinal = (place) => `${place}${["th", "st", "nd", "rd"][place % 10 > 3 || [11, 12, 13].includes(place % 100) ? 0 : place % 10]}`;

  function ago(ms) {
    const minutes = Math.round((Date.now() - ms) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 60);
    if (hours < 24) return `${hours}h ago`;
    return `${Math.round(hours / 24)}d ago`;
  }

  // ---- The league, shared by every widget ----

  async function league(load, settings) {
    const state = await load("sleeper_state");
    const season = String(state.league_season || state.season);
    const week = String(state.display_week || state.week || 1);
    const user = await load("sleeper_user", settings.username ? { sleeper_username: settings.username.trim() } : undefined);
    if (!user?.user_id) throw new Error("No Sleeper user by that name");
    const leagues = await load("sleeper_leagues", { user: user.user_id, season });
    if (!Array.isArray(leagues) || !leagues.length) throw new Error(`No Sleeper football leagues in ${season}`);
    const wanted = settings.league.trim().toLowerCase();
    const chosen = (wanted && leagues.find((one) => one.name.toLowerCase().includes(wanted))) || leagues[0];
    const id = chosen.league_id;
    const [rosters, owners] = await Promise.all([load("sleeper_rosters", { league: id }), load("sleeper_owners", { league: id })]);
    const ownerById = new Map(owners.map((owner) => [owner.user_id, owner]));
    const teams = new Map(
      rosters.map((roster) => {
        const owner = ownerById.get(roster.owner_id);
        const totals = roster.settings ?? {};
        return [
          roster.roster_id,
          {
            id: roster.roster_id,
            name: owner?.metadata?.team_name || owner?.display_name || `Team ${roster.roster_id}`,
            owner: owner?.display_name ?? "",
            wins: totals.wins ?? 0,
            losses: totals.losses ?? 0,
            ties: totals.ties ?? 0,
            pointsFor: decimal(totals.fpts, totals.fpts_decimal),
            pointsAgainst: decimal(totals.fpts_against, totals.fpts_against_decimal),
            maxPoints: decimal(totals.ppts, totals.ppts_decimal),
            waiver: totals.waiver_position,
            streak: roster.metadata?.streak ?? "",
            mine: roster.owner_id === user.user_id || (roster.co_owners ?? []).includes(user.user_id),
          },
        ];
      }),
    );
    // Which team holds each player.
    const holder = new Map(rosters.flatMap((roster) => (roster.players ?? []).map((player) => [player, roster.roster_id])));
    const ranked = [...teams.values()].sort((a, b) => b.wins - a.wins || a.losses - b.losses || b.pointsFor - a.pointsFor);
    const seasonStart = Date.parse(state.season_start_date ?? "");
    return {
      league: chosen,
      id,
      season,
      week,
      weekNumber: Number(week),
      // The day the season's first week began, for a chart's time scale.
      seasonStart: Number.isFinite(seasonStart) ? seasonStart : Date.parse(`${season}-09-05`),
      rosters: new Map(rosters.map((roster) => [roster.roster_id, roster])),
      startWeek: chosen.settings?.start_week ?? 1,
      playoffStart: chosen.settings?.playoff_week_start ?? 15,
      playoffTeams: chosen.settings?.playoff_teams ?? 0,
      scoring: chosen.scoring_settings ?? {},
      teams,
      ranked,
      holder,
      mine: [...teams.values()].find((team) => team.mine),
    };
  }

  async function weekMatchups(load, info) {
    const list = await load("sleeper_matchups", { league: info.id, week: info.week });
    return Array.isArray(list) ? list : [];
  }

  // One week's matchups: the current week live, an earlier one from the
  // slowly refreshed source.
  async function matchupsOf(load, info, week) {
    if (week === info.weekNumber) return weekMatchups(load, info);
    const list = await load("sleeper_matchups_past", { league: info.id, week: String(week) });
    return Array.isArray(list) ? list : [];
  }

  // Every week of the season so far that has points in it, oldest first.
  async function seasonWeeks(load, info) {
    const weeks = [];
    for (let week = info.startWeek; week <= info.weekNumber; week++) weeks.push(week);
    const lists = await Promise.all(weeks.map((week) => matchupsOf(load, info, week)));
    return weeks
      .map((week, index) => ({ week, list: lists[index], live: week === info.weekNumber }))
      .filter(({ list }) => list.some((side) => (side.points ?? 0) > 0));
  }

  // One team's season from those weeks: its points, its opponent's, and the
  // league's median score, week by week.
  function teamWeeks(weeks, info, id) {
    return weeks.map(({ week, list, live }) => {
      const me = list.find((side) => side.roster_id === id);
      const them = list.find((side) => side.matchup_id != null && side.matchup_id === me?.matchup_id && side.roster_id !== me.roster_id);
      const all = list.filter((side) => side.matchup_id != null).map((side) => side.points ?? 0).sort((a, b) => a - b);
      const median = all.length ? (all[Math.floor((all.length - 1) / 2)] + all[Math.ceil((all.length - 1) / 2)]) / 2 : 0;
      return { week, live, mine: me?.points ?? 0, theirs: them?.points ?? 0, opponent: them?.roster_id, median };
    });
  }

  // Roughly when a week was played, in seconds since 1970: the Sunday of it.
  const weekMoment = (info, week) => (info.seasonStart + ((week - 1) * 7 + 4) * DAY_MS) / 1000;

  // The weeks that count towards the table and are over.
  const finished = (weeks, info) => weeks.filter((week) => !week.live && week.week < info.playoffStart);

  // The week's games as pairs of sides, the person's own game first.
  function games(list, info) {
    const byGame = new Map();
    for (const side of list) {
      if (side.matchup_id == null) continue;
      if (!byGame.has(side.matchup_id)) byGame.set(side.matchup_id, []);
      byGame.get(side.matchup_id).push(side);
    }
    const isMine = (side) => Number(Boolean(info.teams.get(side?.roster_id)?.mine));
    return [...byGame.values()].map((sides) => sides.sort((a, b) => isMine(b) - isMine(a))).sort((a, b) => isMine(b[0]) - isMine(a[0]));
  }

  // ---- Players ----

  // Names for player ids. A defence's id is its team's abbreviation and needs
  // no lookup; "0" is an empty slot.
  async function playerNames(load, ids) {
    const named = new Map();
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        if (!id || id === "0") return named.set(id, { short: "Empty", position: "" });
        if (!/^\d+$/.test(id)) return named.set(id, { short: `${id} defense`, full: `${id} defense`, position: "DEF", team: id });
        try {
          const player = await load("sleeper_player", { player: id });
          const first = player.first_name ? `${player.first_name[0]}. ` : "";
          named.set(id, {
            short: `${first}${player.last_name ?? ""}`.trim() || "Unknown",
            full: `${player.first_name ?? ""} ${player.last_name ?? ""}`.trim() || "Unknown",
            position: player.position ?? "",
            team: player.team ?? "FA",
            injury: player.injury_status ?? "",
          });
        } catch {
          named.set(id, { short: "Unknown player", full: "Unknown player", position: "" });
        }
      }),
    );
    return named;
  }

  // One week's projected stats for each player (this week's unless told
  // otherwise), scored by the league's rules.
  async function projections(load, ids, info, week = info.week) {
    const projected = new Map();
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        if (!id || id === "0") return;
        try {
          const weeks = await load("sleeper_projection", { player: id, season: info.season });
          const stats = weeks?.[week]?.stats;
          if (stats) projected.set(id, scored(stats, info.scoring));
        } catch {
          // No projection: counted as nothing.
        }
      }),
    );
    return projected;
  }

  function scored(stats, scoring) {
    let total = 0;
    for (const [key, value] of Object.entries(stats)) {
      if (typeof value === "number" && typeof scoring[key] === "number") total += value * scoring[key];
    }
    return total || stats.pts_ppr || 0;
  }

  const injuryTag = (status) =>
    ({ Questionable: "Q", Doubtful: "D", Out: "O", IR: "IR", PUP: "PUP", Sus: "SUS" })[status] ?? (status ? status.slice(0, 3).toUpperCase() : "");

  // ---- NFL games, from ESPN ----

  async function nflGames(load) {
    const found = new Map();
    let data;
    try {
      data = await load("scores_nfl");
    } catch {
      return found;
    }
    for (const event of data?.events ?? []) {
      const game = event.competitions?.[0];
      const status = event.status ?? game?.status;
      if (!game || !status) continue;
      for (const side of game.competitors ?? []) {
        const other = game.competitors.find((one) => one !== side);
        found.set(side.team.abbreviation, {
          state: status.type.state,
          detail: status.type.shortDetail,
          period: status.period ?? 0,
          clock: status.clock ?? 0,
          date: new Date(event.date),
          opponent: other?.team.abbreviation ?? "",
          home: side.homeAway === "home",
        });
      }
    }
    return found;
  }

  const gameFor = (found, team) => (team && team !== "FA" ? found.get(ESPN_TEAM[team] ?? team) : undefined);

  // How much of a player's game is still to come, from 1 before kickoff to 0
  // at the end. With no scoreboard at all, assume the whole game is to come.
  function stillToPlay(found, game) {
    if (!found.size) return 1;
    if (!game || game.state === "post") return 0;
    if (game.state === "pre") return 1;
    const played = (Math.min(game.period, 4) - 1) * 900 + (900 - game.clock);
    return game.period > 4 ? 0 : Math.max(0, 1 - played / 3600);
  }

  function gameText(found, game) {
    if (!found.size) return "";
    if (!game) return "Bye";
    const where = `${game.home ? "vs" : "@"} ${game.opponent}`;
    if (game.state === "pre") return `${where} · ${dayTime.format(game.date)}`;
    if (game.state === "in") return `${where} · ${game.detail}`;
    return `${where} · Final`;
  }

  // ---- Two line-ups side by side ----

  // A game slot by slot: the head with both totals, a bar of who is favoured,
  // and a row a slot with each player's points and projection. The matchup
  // widget draws the person's own game with it; a game's page draws any game
  // of any week. `key` keeps its rolling numbers apart from another drawing's;
  // onPlayer and onTeam, when given, make the players and teams answer a tap.
  async function lineups({ load, number, info, week, left, right, withBench, key, onPlayer, onTeam }) {
    const current = week === info.weekNumber;
    const bench = (side) => (side?.players ?? []).filter((id) => !(side.starters ?? []).includes(id));
    const ids = [...(left.starters ?? []), ...(right?.starters ?? [])];
    if (withBench) ids.push(...bench(left), ...bench(right));
    const [names, projected, found] = await Promise.all([
      playerNames(load, ids),
      projections(load, ids, info, String(week)),
      current ? nflGames(load) : new Map(),
    ]);

    // This week, a player's points so far plus what is projected for the rest
    // of his game; for a week gone by, what was projected beforehand.
    const game = (id) => gameFor(found, names.get(id)?.team);
    const outlook = (id, points) => {
      if (!id || id === "0") return 0;
      const projection = projected.get(id) ?? 0;
      return current ? points + projection * stillToPlay(found, game(id)) : projection;
    };
    const totals = (side) => {
      const starters = side?.starters ?? [];
      return {
        projected: starters.reduce((sum, id, index) => sum + outlook(id, side.starters_points?.[index] ?? 0), 0),
        toPlay: starters.filter((id) => id !== "0" && found.size && game(id)?.state === "pre").length,
        playing: starters.filter((id) => game(id)?.state === "in").length,
      };
    };
    const mine = totals(left);
    const theirs = totals(right);
    const leftPoints = left.points ?? 0;
    const rightPoints = right?.points ?? 0;
    const leftTeam = info.teams.get(left.roster_id);
    const rightTeam = info.teams.get(right?.roster_id);

    const side = (matchup, team, sideClass, ahead, outlookTotals) => {
      const tap = onTeam && team;
      const wrap = element(tap ? "button" : "div", `${tap ? "fy-tap " : ""}fm-side ${sideClass}${ahead ? " ahead" : ""}`);
      if (tap) {
        wrap.type = "button";
        wrap.addEventListener("click", () => onTeam(team));
      }
      const score = element("div", "fm-score");
      score.append(number(`${key}:total:${sideClass}`, matchup?.points ?? 0, { format: POINTS, flash: current }));
      wrap.append(
        element("div", "fm-team", team?.name ?? "Bye"),
        score,
        element("div", "fm-small", `Projected ${outlookTotals.projected.toFixed(1)}`),
        element("div", "fm-small", team ? `${record(team)}${team.streak ? ` · ${team.streak}` : ""}` : ""),
      );
      return wrap;
    };
    const head = element("div", "fm-head");
    head.append(side(left, leftTeam, "left", leftPoints > rightPoints, mine), element("div", "fm-vs", "vs"), side(right, rightTeam, "right", rightPoints > leftPoints, theirs));

    // This week the bar is the projected share of the points; afterwards, the real one.
    const bar = element("div", "fm-bar");
    const leftSpan = element("span", "mine");
    const rightSpan = element("span", "theirs");
    leftSpan.style.flexGrow = String(Math.max(current ? mine.projected : leftPoints, 0.01));
    rightSpan.style.flexGrow = String(Math.max(current ? theirs.projected : rightPoints, 0.01));
    bar.append(leftSpan, rightSpan);
    const leftLabel = leftTeam?.mine ? "You" : (leftTeam?.name ?? "Left");
    const rightLabel = rightTeam?.mine ? "You" : leftTeam?.mine ? "They" : (rightTeam?.name ?? "Bye");
    const lean = current ? mine.projected - theirs.projected : leftPoints - rightPoints;
    const leader = lean > 0 ? leftLabel : rightLabel;
    const middle = lean === 0 ? "Even" : current ? `${leader} by ${Math.abs(lean).toFixed(1)} projected` : `${leader} won by ${Math.abs(lean).toFixed(2)}`;
    const playLine = (count) => [`${count.toPlay} yet to play`, count.playing ? `${count.playing} playing` : ""].filter(Boolean).join(" · ");
    const odds = element("div", "fm-odds");
    odds.append(element("span", "", found.size ? playLine(mine) : ""), element("span", "", middle), element("span", "", found.size ? playLine(theirs) : ""));

    const rows = element("div", "fm-rows");
    const playerCell = (id, sideClass) => {
      const tap = onPlayer && id !== undefined && id !== "0";
      const cell = element(tap ? "button" : "div", `${tap ? "fy-tap " : ""}fm-name ${sideClass}`);
      if (id === undefined) return cell;
      const player = names.get(id);
      if (tap) {
        cell.type = "button";
        cell.addEventListener("click", () => onPlayer(id, player?.full));
      }
      const line = element("div", "fm-line");
      line.append(element("span", "fm-player", player?.short ?? "Unknown"));
      const tag = injuryTag(player?.injury);
      if (tag) line.append(element("span", "fm-injury", tag));
      const where = player?.position ? [player.position === "DEF" ? "" : `${player.position} ${player.team ?? ""}`.trim(), gameText(found, game(id))].filter(Boolean).join(" · ") : "";
      cell.append(line, element("div", `fm-status${game(id)?.state === "in" ? " live" : ""}`, where));
      return cell;
    };
    const pointsCell = (numberKey, id, points, other, sideClass) => {
      const cell = element("div", `fm-pts ${sideClass}${points < other ? " behind" : ""}`);
      const main = element("div");
      main.append(number(numberKey, points, { format: POINTS, flash: current }));
      const projection = projected.get(id);
      cell.append(main, element("div", "fm-proj", id && id !== "0" && projection !== undefined ? `proj ${projection.toFixed(1)}` : ""));
      return cell;
    };
    const addRow = (rowKey, slot, leftId, leftPts, rightId, rightPts) => {
      rows.append(
        playerCell(leftId, "left"),
        pointsCell(`${key}:${rowKey}:l`, leftId, leftPts, rightPts, "left"),
        element("div", "fm-slot", slot),
        pointsCell(`${key}:${rowKey}:r`, rightId, rightPts, leftPts, "right"),
        playerCell(rightId, "right"),
      );
    };
    const slots = (info.league.roster_positions ?? []).filter((slot) => !NOT_STARTING.includes(slot));
    const count = Math.max(left.starters?.length ?? 0, right?.starters?.length ?? 0);
    for (let index = 0; index < count; index++) {
      const slot = slots[index] ?? "";
      addRow(`s${index}`, SLOT_NAMES[slot] ?? slot, left.starters?.[index], left.starters_points?.[index] ?? 0, right?.starters?.[index], right?.starters_points?.[index] ?? 0);
    }
    const leftBench = bench(left);
    const rightBench = bench(right);
    if (withBench) {
      rows.append(element("div", "fm-section", "Bench"));
      for (let index = 0; index < Math.max(leftBench.length, rightBench.length); index++) {
        const one = leftBench[index];
        const other = rightBench[index];
        addRow(`b${index}`, "BN", one, left.players_points?.[one] ?? 0, other, right?.players_points?.[other] ?? 0);
      }
    }
    return { nodes: [head, bar, odds, rows], names, leftPoints, rightPoints, leftBench, rightBench };
  }

  // A team's name in a table, as the thing in its row that answers a tap. The
  // row listens for the tap itself, so that anywhere along it will do.
  function teamButton(team) {
    const button = element("button", "fy-tap", team.name);
    button.type = "button";
    return button;
  }

  // A player as a row of a list: a slot or a mark, his name with where he
  // plays and his game this week, and his points over his projection.
  function playerRow({ figure, id, names, projected, found, points, onTap }) {
    const player = names.get(id);
    const main = element("span", "fy-player");
    main.append(element("span", "", player?.full ?? player?.short ?? "Unknown"));
    const tag = injuryTag(player?.injury);
    if (tag) main.append(" ", element("span", "fm-injury", tag));
    const game = gameFor(found, player?.team);
    const real = id && id !== "0";
    const about = real ? [player?.position && player.position !== "DEF" ? `${player.position} ${player.team ?? ""}`.trim() : "", gameText(found, game)].filter(Boolean).join(" · ") : "";
    if (about) main.append(element("span", `fy-sub${game?.state === "in" ? " live" : ""}`, about));
    const aside = element("span", "fy-points");
    if (points !== undefined) aside.append(points);
    const projection = projected?.get(id);
    if (real && projection !== undefined) aside.append(element("span", "fy-sub", `proj ${projection.toFixed(1)}`));
    return listRow({ figure, main, aside, onTap: real ? onTap : undefined, clamp: false });
  }

  // A player's week in a line: "13 car, 62 yd, 1 TD · 4 of 6 rec, 161 yd, 2 TD".
  function statLine(stats, position) {
    const has = (key) => (stats[key] ?? 0) !== 0;
    const count = (key) => Math.round(stats[key] ?? 0);
    const scores = (key) => (has(key) ? `, ${count(key)} TD` : "");
    const parts = [];
    if (position === "DEF") {
      parts.push(`${count("pts_allow")} points allowed`);
      if (has("sack")) parts.push(`${count("sack")} sacks`);
      if (has("int")) parts.push(`${count("int")} INT`);
      if (has("fum_rec")) parts.push(`${count("fum_rec")} fumbles recovered`);
      if (has("def_td") || has("def_st_td")) parts.push(`${count("def_td") + count("def_st_td")} TD`);
      return parts.join(" · ");
    }
    if (has("pass_att")) parts.push(`${count("pass_cmp")} of ${count("pass_att")}, ${count("pass_yd")} yd${scores("pass_td")}${has("pass_int") ? `, ${count("pass_int")} INT` : ""}`);
    if (has("rush_att")) parts.push(`${count("rush_att")} car, ${count("rush_yd")} yd${scores("rush_td")}`);
    if (has("rec_tgt") || has("rec")) parts.push(`${count("rec")} of ${count("rec_tgt")} rec, ${count("rec_yd")} yd${scores("rec_td")}`);
    if (has("fga") || has("xpa")) parts.push(`${count("fgm")} of ${count("fga")} FG, ${count("xpm")} of ${count("xpa")} XP`);
    if (has("fum_lost")) parts.push(`${count("fum_lost")} fumble lost`);
    return parts.join(" · ");
  }

  // Each team's all-play record over some weeks: how it would have done
  // playing every other team every week.
  function allPlay(weeks) {
    const tally = new Map();
    for (const { list } of weeks) {
      const scores = list.filter((side) => side.matchup_id != null).map((side) => [side.roster_id, side.points ?? 0]);
      for (const [id, points] of scores) {
        const entry = tally.get(id) ?? { ...NO_TALLY };
        const beat = scores.filter(([other, theirs]) => other !== id && theirs < points).length;
        const lost = scores.filter(([other, theirs]) => other !== id && theirs > points).length;
        entry.wins += beat;
        entry.losses += lost;
        entry.expected += scores.length > 1 ? beat / (scores.length - 1) : 0;
        entry.total += points;
        entry.games += 1;
        entry.best = Math.max(entry.best, points);
        tally.set(id, entry);
      }
    }
    return tally;
  }

  const MOVES = { trade: ["arrow-left-right", "Trade"], waiver: ["gavel", "Waiver claim"], free_agent: ["user-plus", "Free agent"], commissioner: ["repeat", "Commissioner"] };
  const PLACES = { 1: "Championship", 3: "Third place", 5: "Fifth place", 7: "Seventh place" };
  const gameName = (info, game) => PLACES[game.p] ?? `Week ${info.playoffStart + game.r - 1}, game ${game.m}`;

  // ---- Pages of detail ----

  // What a tap on a team, a game, a player, a move or a bracket game opens.
  // Every widget makes its own set from its context, and the pages open one
  // another: a team's line-up leads to its players, its season to each game.
  function depth({ detail, load, number, chart, ask, open, settings }) {
    const pages = {
      team: (team) => detail(team.name, teamPage(team.id), { live: true }),
      matchup: (info, week, rosterId, otherId) =>
        detail(`${info.teams.get(rosterId)?.name ?? "A team"} vs ${info.teams.get(otherId)?.name ?? "bye"} · Week ${week}`, matchupPage(week, rosterId), { live: true }),
      // `extra` is more facts the caller already knows, shown first.
      player: (id, name, extra = []) => detail(name || "Player", playerPage(id, extra), { live: true }),
      move: (move, info) => {
        const teams = (move.roster_ids ?? []).map((id) => info.teams.get(id)?.name).filter(Boolean);
        detail(`${(MOVES[move.type] ?? ["", "Move"])[1]} · ${teams.join(" and ") || "a team"}`, movePage(move));
      },
      game: (info, game) => detail(gameName(info, game), gamePage(game.m), { live: true }),
    };

    // Draw a page again after a choice on it was picked.
    const again = (content, build) => {
      const fresh = element("div");
      Promise.resolve()
        .then(() => build(fresh))
        .then(() => content.replaceChildren(...fresh.childNodes))
        .catch((error) => content.replaceChildren(message(error.message)));
    };
    const heading = (text) => element("div", "fy-heading", text);
    const list = (...rows) => {
      const wrap = element("div", "fy-list");
      wrap.append(...rows);
      return wrap;
    };

    // One team: its figures, then either this week's line-up or the season
    // week by week, whichever is picked.
    function teamPage(id) {
      let view = "lineup";
      const build = async (content) => {
        const info = await league(load, settings);
        const team = info.teams.get(id);
        if (!team) throw new Error("That team is no longer in the league.");
        const weeks = await seasonWeeks(load, info);
        const rows = teamWeeks(weeks, info, id);
        const tally = allPlay(finished(weeks, info)).get(id);
        const standing = info.ranked.indexOf(team) + 1;
        const pointsRank = [...info.teams.values()].sort((a, b) => b.pointsFor - a.pointsFor).indexOf(team) + 1;
        const played = team.wins + team.losses + team.ties;
        const budget = info.league.settings?.waiver_budget;
        const spent = info.rosters.get(id)?.settings?.waiver_budget_used;
        content.append(
          facts([
            ["Record", `${record(team)} · ${ordinal(standing)} of ${info.ranked.length}`],
            ["Streak", team.streak],
            ["Points for", `${team.pointsFor.toFixed(1)} · #${pointsRank}`],
            ["Points against", team.pointsAgainst.toFixed(1)],
            ["Per week", played ? (team.pointsFor / played).toFixed(1) : undefined],
            ["Best week", tally ? tally.best.toFixed(1) : undefined],
            ["Line-up efficiency", team.maxPoints ? `${Math.round((team.pointsFor / team.maxPoints) * 100)}%` : undefined],
            ["All-play", tally ? `${tally.wins}-${tally.losses}` : undefined],
            ["Luck, in wins", tally ? signed(team.wins - tally.expected) : undefined],
            ["Waiver place", team.waiver],
            ["Waiver budget left", budget && spent !== undefined ? `$${budget - spent}` : undefined],
            ["Manager", team.owner !== team.name ? team.owner : undefined],
          ]),
          choice([["lineup", `Week ${info.week} line-up`], ["season", "Week by week"]], view, (picked) => {
            view = picked;
            again(content, build);
          }),
        );

        if (view === "season") {
          if (!rows.length) return content.append(message("No weeks played yet"));
          // The week being played is left off the chart: half a score would
          // look like a collapse.
          const over = rows.filter((row) => !row.live);
          if (over.length > 1) {
            const graph = chart(`team:${id}`, {
              x: over.map((row) => weekMoment(info, row.week)),
              axes: true,
              series: [
                { label: team.name, values: over.map((row) => row.mine), colour: "accent", fill: true },
                { label: "Opponent", values: over.map((row) => row.theirs), colour: "text" },
                { label: "League median", values: over.map((row) => row.median), colour: "overlay" },
              ],
            });
            graph.classList.add("fy-chart");
            content.append(graph, element("p", "muted", `The shaded line is ${team.name}; the plain one is each week's opponent, and the faint one the league's median score.`));
          }
          content.append(
            list(
              ...[...rows].reverse().map((row) => {
                const other = info.teams.get(row.opponent);
                const result = row.live ? "Playing" : row.mine > row.theirs ? "Beat" : row.mine < row.theirs ? "Lost to" : "Tied";
                return listRow({
                  figure: `W${row.week}`,
                  main: other ? `${result} ${other.name}` : "No game",
                  aside: other ? `${row.mine.toFixed(2)} – ${row.theirs.toFixed(2)}` : row.mine.toFixed(2),
                  onTap: other ? () => pages.matchup(info, row.week, id, row.opponent) : undefined,
                });
              }),
            ),
          );
          return;
        }

        // This week's line-up, from the matchup while there is one and from
        // the roster otherwise.
        const side = (await weekMatchups(load, info)).find((one) => one.roster_id === id);
        const roster = info.rosters.get(id) ?? {};
        const starters = side?.starters ?? roster.starters ?? [];
        const reserve = roster.reserve ?? [];
        const everyone = side?.players ?? roster.players ?? [];
        const benched = everyone.filter((player) => !starters.includes(player) && !reserve.includes(player));
        const ids = [...starters, ...benched, ...reserve];
        const [names, projected, found] = await Promise.all([playerNames(load, ids), projections(load, ids, info), nflGames(load)]);
        const slots = (info.league.roster_positions ?? []).filter((slot) => !NOT_STARTING.includes(slot));
        const row = (figure, player, points) =>
          playerRow({
            figure,
            id: player,
            names,
            projected,
            found,
            points: side ? number(`team:${id}:${player}:${figure}`, points ?? 0, { format: POINTS, flash: true }) : undefined,
            onTap: () => pages.player(player, names.get(player)?.full),
          });
        const now = rows.find((one) => one.live);
        const other = info.teams.get(now?.opponent);
        if (other) {
          content.append(
            list(
              listRow({
                figure: `W${info.week}`,
                main: `Playing ${other.name} (${record(other)})`,
                aside: `${now.mine.toFixed(2)} – ${now.theirs.toFixed(2)}`,
                onTap: () => pages.matchup(info, info.weekNumber, id, other.id),
              }),
            ),
          );
        }
        content.append(heading("Starting"), list(...starters.map((player, index) => row(SLOT_NAMES[slots[index]] ?? slots[index] ?? "", player, side?.starters_points?.[index]))));
        if (benched.length) content.append(heading("Bench"), list(...benched.map((player) => row("BN", player, side?.players_points?.[player]))));
        if (reserve.length) content.append(heading("Injured reserve"), list(...reserve.map((player) => row("IR", player, side?.players_points?.[player]))));
      };
      return build;
    }

    // One game of one week: both line-ups side by side with the benches, and
    // what each side left on the bench.
    function matchupPage(week, rosterId) {
      return async (content) => {
        const info = await league(load, settings);
        const all = await matchupsOf(load, info, week);
        const left = all.find((side) => side.roster_id === rosterId);
        if (!left || left.matchup_id == null) throw new Error(`No game for that team in week ${week}.`);
        const right = all.find((side) => side.matchup_id === left.matchup_id && side.roster_id !== rosterId);
        const view = await lineups({
          load,
          number,
          info,
          week,
          left,
          right,
          withBench: true,
          key: `game:${week}:${rosterId}`,
          onPlayer: (id, name) => pages.player(id, name),
          onTeam: (team) => pages.team(team),
        });
        const wrap = element("div", "fm fm-page");
        wrap.append(...view.nodes);
        const benchPoints = (side, ids) => ids.reduce((sum, id) => sum + (side?.players_points?.[id] ?? 0), 0);
        const best = [left, right]
          .flatMap((side) => (side?.starters ?? []).map((id, index) => [id, side.starters_points?.[index] ?? 0]))
          .sort((a, b) => b[1] - a[1])[0];
        const leftTeam = info.teams.get(left.roster_id);
        const rightTeam = info.teams.get(right?.roster_id);
        content.append(
          wrap,
          facts([
            ["Top scorer", best && best[1] > 0 ? `${view.names.get(best[0])?.full ?? "Unknown"} · ${best[1].toFixed(2)}` : undefined],
            [`${leftTeam?.name ?? "Left"} bench`, benchPoints(left, view.leftBench).toFixed(2)],
            [rightTeam ? `${rightTeam.name} bench` : "", rightTeam ? benchPoints(right, view.rightBench).toFixed(2) : undefined],
          ]),
        );
      };
    }

    // One player: who has him here, his game and projection this week, how
    // his season has gone week by week against what was projected, and what
    // Sleeper knows of him.
    function playerPage(id, extra) {
      return async (content) => {
        if (!id || id === "0") throw new Error("That slot is empty.");
        const info = await league(load, settings);
        const defense = !/^\d+$/.test(id);
        const [raw, stats, projs, found, names, matchups] = await Promise.all([
          defense ? null : load("sleeper_player", { player: id }).catch(() => null),
          load("sleeper_stats", { player: id, season: info.season }).catch(() => null),
          load("sleeper_projection", { player: id, season: info.season }).catch(() => null),
          nflGames(load),
          playerNames(load, [id]),
          weekMatchups(load, info),
        ]);
        const player = names.get(id) ?? {};
        const holder = info.teams.get(info.holder.get(id));
        const side = holder ? matchups.find((one) => one.roster_id === holder.id) : undefined;
        const starting = side ? (side.starters ?? []).includes(id) : undefined;
        const game = gameFor(found, player.team);

        // His points each week by this league's rules; this week's are the
        // live ones when a team here has him.
        const weeks = [];
        for (let week = info.startWeek; week <= info.weekNumber; week++) {
          const stat = stats?.[week];
          const proj = projs?.[week];
          const live = week === info.weekNumber;
          let points = stat?.stats ? scored(stat.stats, info.scoring) : null;
          if (live && game && game.state !== "pre" && side?.players_points?.[id] !== undefined) points = side.players_points[id];
          const entry = stat ?? proj;
          weeks.push({
            week,
            live,
            points,
            projected: proj?.stats ? scored(proj.stats, info.scoring) : null,
            opponent: entry?.opponent ? `${entry.is_away_team ? "@" : "vs"} ${entry.opponent}` : "",
            line: stat?.stats ? statLine(stat.stats, player.position) : "",
            when: Date.parse(entry?.date ?? "") / 1000 || weekMoment(info, week),
          });
        }
        const played = weeks.filter((week) => week.points !== null && !(week.live && game?.state !== "post"));
        const total = played.reduce((sum, week) => sum + week.points, 0);
        const now = weeks.at(-1);
        const height = Number(raw?.height);

        content.append(
          facts([
            ...extra,
            ["Plays", defense ? "Team defense" : [player.position, player.team, raw?.number != null ? `#${raw.number}` : ""].filter(Boolean).join(" · ")],
            ["In this league", holder ? `${holder.mine ? "Yours" : holder.name}${starting === undefined ? "" : starting ? " · starting" : " · on the bench"}` : "Free agent"],
            ["This week", gameText(found, game)],
            ["Projected this week", now?.projected != null ? now.projected.toFixed(1) : undefined],
            ["Points this week", now?.points != null ? number(`player:${id}:now`, now.points, { format: POINTS, flash: true }) : undefined],
            ["Season points", played.length ? total.toFixed(1) : undefined],
            ["Per game", played.length ? (total / played.length).toFixed(1) : undefined],
            ["Best week", played.length ? Math.max(...played.map((week) => week.points)).toFixed(1) : undefined],
            ["Injury", [raw?.injury_status, raw?.injury_body_part].filter(Boolean).join(" · ")],
            ["Practice", raw?.practice_description],
            ["Depth chart", raw?.depth_chart_position ? `${raw.depth_chart_position}${raw.depth_chart_order ?? ""}` : undefined],
            ["Age", raw?.age],
            ["Experience", raw?.years_exp == null ? undefined : raw.years_exp === 0 ? "Rookie" : `${raw.years_exp} year${raw.years_exp === 1 ? "" : "s"}`],
            ["Height", height ? `${Math.floor(height / 12)} ft ${height % 12} in` : undefined],
            ["Weight", raw?.weight ? `${raw.weight} lb` : undefined],
            ["College", raw?.college],
          ]),
        );
        if (raw?.injury_notes) content.append(element("p", "", raw.injury_notes));

        if (weeks.length > 1 && weeks.some((week) => week.points !== null)) {
          const graph = chart(`player:${id}`, {
            x: weeks.map((week) => week.when),
            axes: true,
            series: [
              { label: "Points", values: weeks.map((week) => week.points), colour: "accent", fill: true },
              { label: "Projected", values: weeks.map((week) => week.projected), colour: "overlay" },
            ],
          });
          graph.classList.add("fy-chart");
          content.append(graph, element("p", "muted", "Points each week by this league's scoring; the faint line is what was projected."));
        }
        content.append(
          list(
            ...[...weeks].reverse().map((week) => {
              const aside = element("span", "fy-points");
              aside.append(week.points !== null ? week.points.toFixed(2) : "–");
              if (week.projected !== null) aside.append(element("span", "fy-sub", `proj ${week.projected.toFixed(1)}`));
              const main = element("span", "fy-player");
              main.append(element("span", "", week.opponent || "Did not play"));
              const under = week.line || (week.live && week.opponent && week.points === null ? "Yet to play" : "");
              if (under) main.append(element("span", "fy-sub", under));
              return listRow({ figure: `W${week.week}`, main, aside, clamp: false });
            }),
          ),
        );

        const name = player.full ?? "this player";
        const buttons = element("div", "button-row");
        buttons.append(actionButton("Ask Clank for the latest", () => ask(`What is the latest news on ${name}${defense ? "" : `, the ${player.team ?? ""} ${player.position ?? "player"}`}, for fantasy football this week?`), "button primary"));
        if (raw?.espn_id) buttons.append(actionButton("His page on ESPN", () => open(`https://www.espn.com/nfl/player/_/id/${encodeURIComponent(raw.espn_id)}`)));
        content.append(buttons);
      };
    }

    // One move: what kind, when, and every player and team in it.
    function movePage(move) {
      return async (content) => {
        const info = await league(load, settings);
        const adds = Object.entries(move.adds ?? {});
        const drops = Object.entries(move.drops ?? {});
        const ids = [...adds, ...drops].map(([id]) => id);
        const [names, projected, found] = await Promise.all([playerNames(load, ids), projections(load, ids, info), nflGames(load)]);
        const done = move.status_updated ?? move.created;
        const bid = move.settings?.waiver_bid;
        content.append(
          facts([
            ["Kind", (MOVES[move.type] ?? ["", "Move"])[1]],
            ["Went through", done ? dateTime.format(new Date(done)) : undefined],
            ["Asked for", move.created && done - move.created > 60000 ? dateTime.format(new Date(move.created)) : undefined],
            ["Bid", bid !== undefined ? `$${bid}` : undefined],
            ["Week", move.leg],
          ]),
        );
        const row = (mark, id) => {
          const holder = info.teams.get(info.holder.get(id));
          const built = playerRow({ figure: mark, id, names, projected, found, onTap: () => pages.player(id, names.get(id)?.full) });
          built.querySelector(".fy-player").append(element("span", "fy-sub", holder ? `Now with ${holder.mine ? "you" : holder.name}` : "Now a free agent"));
          return built;
        };
        if (move.type === "trade") {
          for (const rosterId of move.roster_ids ?? []) {
            const got = adds.filter(([, roster]) => roster === rosterId);
            const extras = [
              ...(move.waiver_budget ?? []).filter((budget) => budget.receiver === rosterId).map((budget) => `$${budget.amount} of waiver budget`),
              ...(move.draft_picks ?? []).filter((pick) => pick.owner_id === rosterId).map((pick) => `A ${pick.season} round ${pick.round} pick`),
            ];
            content.append(heading(`${info.teams.get(rosterId)?.name ?? "A team"} gets`), list(...got.map(([id]) => row("+", id)), ...extras.map((text) => listRow({ figure: "+", main: text }))));
          }
        } else {
          if (adds.length) content.append(heading("Added"), list(...adds.map(([id]) => row("+", id))));
          if (drops.length) content.append(heading("Dropped"), list(...drops.map(([id]) => row("−", id))));
        }
        const teams = (move.roster_ids ?? []).map((id) => info.teams.get(id)).filter(Boolean);
        if (teams.length) {
          content.append(
            heading(teams.length > 1 ? "Teams" : "Team"),
            list(...teams.map((team) => listRow({ figure: ordinal(info.ranked.indexOf(team) + 1), main: team.name, aside: `${record(team)} · ${team.pointsFor.toFixed(1)} pts`, onTap: () => pages.team(team) }))),
          );
        }
      };
    }

    // One game of the bracket: who is in it or where they come from, where
    // its winner and loser go, and the two teams compared.
    function gamePage(m) {
      return async (content) => {
        const info = await league(load, settings);
        const bracket = await load("sleeper_bracket", { league: info.id });
        const game = (Array.isArray(bracket) ? bracket : []).find((one) => one.m === m);
        if (!game) throw new Error("That game is no longer in the bracket.");
        const week = info.playoffStart + game.r - 1;
        const seed = new Map(info.ranked.map((team, index) => [team.id, index + 1]));
        const next = (how) => bracket.find((one) => one.t1_from?.[how] === m || one.t2_from?.[how] === m);
        const [first, second] = [info.teams.get(game.t1), info.teams.get(game.t2)];
        content.append(
          facts([
            ["Played in", `Week ${week}`],
            ["For", PLACES[game.p]],
            ["Winner", info.teams.get(game.w)?.name],
            ["Winner goes to", next("w") ? gameName(info, next("w")) : undefined],
            ["Loser goes to", next("l") ? gameName(info, next("l")) : undefined],
          ]),
        );
        content.append(
          list(
            ...["t1", "t2"].map((slot) => {
              const team = info.teams.get(game[slot]);
              if (team) {
                const result = game.w ? (game.w === team.id ? " · won" : " · lost") : "";
                return listRow({ figure: `#${seed.get(team.id) ?? "?"}`, main: `${team.name}${result}`, aside: `${record(team)} · ${team.pointsFor.toFixed(1)} pts`, onTap: () => pages.team(team) });
              }
              const from = game[`${slot}_from`];
              const earlier = bracket.find((one) => one.m === (from?.w ?? from?.l));
              if (!earlier) return listRow({ figure: "–", main: "Undecided" });
              return listRow({ figure: "–", main: `${from.w ? "Winner" : "Loser"} of ${gameName(info, earlier)}`, onTap: () => pages.game(info, earlier) });
            }),
          ),
        );
        if (!first || !second) return;

        const weeks = await seasonWeeks(load, info);
        const playing = weeks.find((one) => one.week === week)?.list ?? [];
        const sideOf = (team) => playing.find((side) => side.roster_id === team.id);
        if (sideOf(first) && sideOf(first).matchup_id === sideOf(second)?.matchup_id) {
          content.append(
            list(listRow({ figure: `W${week}`, main: "The game, line-up by line-up", aside: `${(sideOf(first).points ?? 0).toFixed(2)} – ${(sideOf(second).points ?? 0).toFixed(2)}`, onTap: () => pages.matchup(info, week, first.id, second.id) })),
          );
        }
        const tally = allPlay(finished(weeks, info));
        const table = element("table", "detail-table fy-compare");
        const line = (cells, tag = "td") => {
          const row = element("tr");
          row.append(...cells.map((cell) => element(tag, "", cell)));
          table.append(row);
        };
        const each = (label, value) => line([label, value(first), value(second)]);
        const games = (team) => team.wins + team.losses + team.ties;
        line(["", first.name, second.name], "th");
        each("Record", record);
        each("Points for", (team) => team.pointsFor.toFixed(1));
        each("Points against", (team) => team.pointsAgainst.toFixed(1));
        each("Per week", (team) => (games(team) ? (team.pointsFor / games(team)).toFixed(1) : "–"));
        each("Best week", (team) => (tally.get(team.id)?.best ?? 0).toFixed(1));
        each("All-play", (team) => `${tally.get(team.id)?.wins ?? 0}-${tally.get(team.id)?.losses ?? 0}`);
        each("Luck, in wins", (team) => signed(team.wins - (tally.get(team.id)?.expected ?? 0)));
        each("Streak", (team) => team.streak);
        content.append(table);

        const met = teamWeeks(weeks, info, first.id).filter((row) => row.opponent === second.id && row.week !== week);
        content.append(heading("Meetings this season"));
        if (!met.length) content.append(element("p", "muted", "They have not played each other this season."));
        else {
          content.append(
            list(
              ...met.map((row) =>
                listRow({
                  figure: `W${row.week}`,
                  main: row.live ? "Playing now" : row.mine === row.theirs ? "Tied" : `${row.mine > row.theirs ? first.name : second.name} won`,
                  aside: `${row.mine.toFixed(2)} – ${row.theirs.toFixed(2)}`,
                  onTap: () => pages.matchup(info, row.week, first.id, second.id),
                }),
              ),
            ),
          );
        }
        if (info.weekNumber < info.playoffStart) content.append(element("p", "muted", `Seeded as the table stands today. The playoffs begin in week ${info.playoffStart}.`));
      };
    }

    return pages;
  }

  // ---- This week's matchup ----

  registerWidget("fantasy-matchup", {
    name: "Fantasy matchup",
    description: "Your Sleeper matchup this week, live, slot by slot, with projections and each player's game. Tap for the benches, then any player or team.",
    accent: "var(--mauve)",
    title: "Matchup",
    size: [6, 8],
    settings: SETTINGS,
    styles: `
      /* Shared by every fantasy widget and page. A thing that answers a tap but
         should look like what it was: these come first so that the class it
         also carries decides its box and type. */
      .fy-tap { display: block; width: 100%; margin: 0; padding: 0; border: 0; background: none; color: inherit; font: inherit; text-align: left; cursor: pointer; transition: opacity 0.12s ease; }
      .fy-tap:active { opacity: 0.6; }
      .fy-player { display: block; }
      .fy-sub { display: block; color: var(--muted); font-size: 0.78em; font-weight: 400; }
      .fy-sub.live { color: var(--green); }
      .fy-points { display: block; color: var(--text); font-size: 1.15em; font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; }
      .fy-heading { color: var(--muted); font-size: 0.78rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; }
      .fy-heading + .fy-list { margin-top: 0.3rem; }
      .fy-chart { height: 14rem; flex: none; }
      .fy-compare td:not(:first-child), .fy-compare th:not(:first-child) { text-align: right; font-variant-numeric: tabular-nums; }
      .fy-compare td:first-child { color: var(--muted); }
      .fy-more { color: var(--muted); font-size: 0.78em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

      .fm { display: flex; flex-direction: column; height: 100%; gap: min(2cqh, 0.8rem); }
      .fm.fm-page { height: auto; gap: 0.8rem; }
      .fm.fm-page .fm-rows { overflow: visible; }
      .fm-head { display: grid; grid-template-columns: 1fr auto 1fr; align-items: end; gap: 0.6rem; }
      .fm-side { display: flex; flex-direction: column; min-width: 0; }
      .fm-side.right { align-items: flex-end; text-align: right; }
      .fm-team { font-size: max(0.85rem, min(4cqh, 4.2cqw)); font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
      .fm-score { font-size: max(1.6rem, min(11cqh, 11cqw)); font-weight: 300; line-height: 1.05; font-variant-numeric: tabular-nums; color: var(--muted); }
      .fm-side.ahead .fm-score { color: var(--accent); }
      .fm-small { color: var(--muted); font-size: max(0.72rem, min(2.8cqh, 2.9cqw)); white-space: nowrap; }
      .fm-vs { color: var(--muted); font-size: max(0.8rem, min(3cqh, 3cqw)); padding-bottom: 2.4em; }
      .fm-bar { display: flex; height: 0.45rem; border-radius: 1rem; overflow: hidden; background: var(--line); gap: 2px; }
      .fm-bar span { transition: flex-grow 0.8s ease; }
      .fm-bar .mine { background: var(--accent); }
      .fm-bar .theirs { background: var(--overlay); }
      .fm-odds { display: flex; justify-content: space-between; color: var(--muted); font-size: max(0.72rem, min(2.6cqh, 2.7cqw)); margin-top: -0.3rem; }
      .fm-rows { display: grid; grid-template-columns: minmax(0, 1fr) auto 2.8em auto minmax(0, 1fr); column-gap: 0.55em; align-content: start;
                 font-size: max(0.78rem, min(2.9cqh, 2.9cqw)); overflow: auto; min-height: 0; }
      .fm-rows > * { padding: 0.28em 0; border-bottom: 1px solid var(--line); min-width: 0; }
      .fm-name .fm-line { display: flex; align-items: baseline; gap: 0.35em; white-space: nowrap; }
      .fm-name.right .fm-line { flex-direction: row-reverse; }
      .fm-name.right { text-align: right; }
      .fm-player { overflow: hidden; text-overflow: ellipsis; }
      .fm-status { color: var(--muted); font-size: 0.74em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fm-status.live { color: var(--green); }
      .fm-injury { color: var(--peach); font-size: 0.74em; font-weight: 700; }
      .fm-pts { text-align: right; font-variant-numeric: tabular-nums; font-weight: 600; white-space: nowrap; }
      .fm-pts.right { text-align: left; }
      .fm-pts.behind > div:first-child { color: var(--muted); font-weight: 400; }
      .fm-proj { color: var(--muted); font-size: 0.74em; font-weight: 400; }
      .fm-slot { text-align: center; color: var(--muted); font-size: 0.72em; font-weight: 700; letter-spacing: 0.04em; align-self: stretch; display: flex; align-items: center; justify-content: center; }
      .fm-section { grid-column: 1 / -1; color: var(--muted); font-size: 0.72em; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; padding-top: 1em; }
      /* On a game's page the sizes are fixed: there is no widget to measure against. */
      .fm.fm-page .fm-team { font-size: 1.25rem; }
      .fm.fm-page .fm-score { font-size: 3.2rem; }
      .fm.fm-page .fm-small, .fm.fm-page .fm-odds, .fm.fm-page .fm-vs { font-size: 0.9rem; }
      .fm.fm-page .fm-rows { font-size: 1.05rem; }
    `,
    render(context) {
      const { body, settings, refresh, load, number, notice, setTitle, maximized } = context;
      const pages = depth(context);
      // The totals when last drawn, to glow when either changes.
      let lastPoints = null;
      refresh(30, async () => {
        const info = await league(load, settings);
        if (!info.mine) throw new Error("You have no team in this league");
        setTitle(`${info.league.name} · Week ${info.week}`);
        const list = await weekMatchups(load, info);
        const me = list.find((side) => side.roster_id === info.mine.id);
        if (!me || me.matchup_id == null) {
          body.replaceChildren(message(`No matchup for you in week ${info.week}`));
          return;
        }
        const them = list.find((side) => side.matchup_id === me.matchup_id && side.roster_id !== me.roster_id);
        // Filling the screen it adds the benches, and every player and both
        // teams open a page of their own.
        const view = await lineups({
          load,
          number,
          info,
          week: info.weekNumber,
          left: me,
          right: them,
          withBench: maximized,
          key: "now",
          onPlayer: maximized ? (id, name) => pages.player(id, name) : undefined,
          onTeam: maximized ? (team) => pages.team(team) : undefined,
        });
        const wrap = element("div", "fm");
        wrap.append(...view.nodes);
        body.replaceChildren(wrap);
        // Points going up on either side is the thing worth a glance.
        const total = `${view.leftPoints}:${view.rightPoints}`;
        if (lastPoints !== null && lastPoints !== total) notice();
        lastPoints = total;
      });
    },
  });

  // ---- My season ----

  registerWidget("fantasy-season", {
    name: "Fantasy season",
    description: "Your Sleeper season week by week: wins and losses, points for and against, and how you rank. Tap for every week, each of which opens its game.",
    accent: "var(--mauve)",
    title: "My season",
    size: [6, 3],
    settings: SETTINGS,
    styles: `
      .fz { display: flex; flex-direction: column; height: 100%; gap: 0.5rem; }
      .fz-stats { display: flex; gap: min(4cqw, 1.6rem); flex-wrap: wrap; }
      .fz-stat { display: flex; flex-direction: column; }
      .fz-value { font-size: max(1rem, min(11cqh, 4.6cqw)); font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.1; }
      .fz-label { color: var(--muted); font-size: max(0.68rem, min(6cqh, 2.4cqw)); text-transform: uppercase; letter-spacing: 0.06em; }
      .fz-chart { flex: 1; min-height: 3rem; display: flex; flex-direction: column; }
      .fz-chart svg { flex: 1; width: 100%; min-height: 0; }
      .fz-win { fill: var(--green); }
      .fz-loss { fill: var(--red); }
      .fz-live { fill: var(--accent); }
      .fz-opp { stroke: var(--text); stroke-width: 2; vector-effect: non-scaling-stroke; }
      .fz-median { stroke: var(--muted); stroke-width: 1.5; stroke-dasharray: 4 3; fill: none; vector-effect: non-scaling-stroke; }
      .fz-weeks { display: flex; color: var(--muted); font-size: max(0.65rem, min(5.5cqh, 2.2cqw)); }
      .fz-weeks span { flex: 1; text-align: center; }
      .fz-key { color: var(--muted); font-size: max(0.65rem, min(5.5cqh, 2.2cqw)); }
      .fz.full { overflow-y: auto; gap: 0.9rem; }
      .fz.full > * { flex: none; }
      .fz.full .fz-value { font-size: 1.7rem; }
      .fz.full .fz-label, .fz.full .fz-weeks, .fz.full .fz-key { font-size: 0.78rem; }
      .fz.full .fz-chart { height: 34cqh; min-height: 9rem; }
    `,
    render(context) {
      const { body, settings, refresh, load, setTitle, maximized } = context;
      const pages = depth(context);
      refresh(60, async () => {
        const info = await league(load, settings);
        if (!info.mine) throw new Error("You have no team in this league");
        setTitle(`${info.mine.name} · season`);
        const weeks = await seasonWeeks(load, info);
        const rows = teamWeeks(weeks, info, info.mine.id);
        const tally = allPlay(finished(weeks, info)).get(info.mine.id);
        const pointsRank = [...info.teams.values()].sort((a, b) => b.pointsFor - a.pointsFor).findIndex((team) => team.mine) + 1;
        const standing = info.ranked.findIndex((team) => team.mine) + 1;
        const games = info.mine.wins + info.mine.losses + info.mine.ties;

        const stats = element("div", "fz-stats");
        const stat = (value, label) => {
          const block = element("div", "fz-stat");
          block.append(element("div", "fz-value", value), element("div", "fz-label", label));
          return block;
        };
        stats.append(
          stat(record(info.mine), `Record · ${ordinal(standing)}`),
          stat(info.mine.pointsFor.toFixed(1), `Points for · #${pointsRank}`),
          stat(info.mine.pointsAgainst.toFixed(1), "Against"),
          stat(games ? (info.mine.pointsFor / games).toFixed(1) : "–", "Per week"),
          stat(info.mine.maxPoints ? `${Math.round((info.mine.pointsFor / info.mine.maxPoints) * 100)}%` : "–", "Lineup efficiency"),
          stat(tally ? `${tally.wins}-${tally.losses}` : "–", "All-play"),
        );
        if (maximized && tally) stats.append(stat(tally.best.toFixed(1), "Best week"), stat(signed(info.mine.wins - tally.expected), "Luck, in wins"));

        // Bars for my points each week, green for a win and red for a loss;
        // a white tick for the opponent and a dashed line for the league median.
        const chart = element("div", "fz-chart");
        if (rows.length) {
          const top = Math.max(...rows.flatMap((row) => [row.mine, row.theirs, row.median]), 1) * 1.05;
          const width = rows.length * 10;
          const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
          svg.setAttribute("viewBox", `0 0 ${width} 100`);
          svg.setAttribute("preserveAspectRatio", "none");
          const add = (tag, attrs) => {
            const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
            for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
            svg.append(node);
            return node;
          };
          const y = (value) => 100 - (value / top) * 100;
          rows.forEach((row, index) => {
            const result = row.live ? "fz-live" : row.mine > row.theirs ? "fz-win" : "fz-loss";
            add("rect", { class: result, x: index * 10 + 2, y: y(row.mine), width: 6, height: 100 - y(row.mine), rx: 0.8 });
            add("line", { class: "fz-opp", x1: index * 10 + 1, x2: index * 10 + 9, y1: y(row.theirs), y2: y(row.theirs) });
          });
          add("polyline", { class: "fz-median", points: rows.map((row, index) => `${index * 10 + 5},${y(row.median)}`).join(" ") });
          const labels = element("div", "fz-weeks");
          labels.append(...rows.map((row) => element("span", "", maximized ? `W${row.week} ${row.mine.toFixed(0)}` : String(row.week))));
          chart.append(svg, labels);
        }
        const wrap = element("div", maximized ? "fz full" : "fz");
        wrap.append(stats, chart);
        if (maximized) {
          // Filling the screen: every week as a row that opens its game, and
          // the way to the whole team.
          wrap.append(element("div", "fz-key", "Bars are your points (green won, red lost, mauve live). The line across each is your opponent; the dashed line is the league median."));
          const list = element("div", "fz-list");
          list.append(
            ...[...rows].reverse().map((row) => {
              const other = info.teams.get(row.opponent);
              const result = row.live ? "Playing" : row.mine > row.theirs ? "Beat" : row.mine < row.theirs ? "Lost to" : "Tied with";
              return listRow({
                figure: `W${row.week}`,
                main: other ? `${result} ${other.name}` : "No game",
                aside: other ? `${row.mine.toFixed(2)} – ${row.theirs.toFixed(2)} · median ${row.median.toFixed(1)}` : row.mine.toFixed(2),
                onTap: other ? () => pages.matchup(info, row.week, info.mine.id, row.opponent) : undefined,
              });
            }),
          );
          const buttons = element("div", "button-row");
          buttons.append(actionButton("My team and line-up", () => pages.team(info.mine)));
          wrap.append(list, buttons);
        }
        body.replaceChildren(wrap);
      });
    },
  });

  // ---- The league's games this week ----

  registerWidget("fantasy-scoreboard", {
    name: "Fantasy scoreboard",
    description: "Every game in your Sleeper league this week, live. Tap for each side's top scorer, then a game for both line-ups.",
    accent: "var(--mauve)",
    title: "This week",
    size: [3, 5],
    settings: SETTINGS,
    styles: `
      .fb { display: grid; grid-template-columns: repeat(auto-fill, minmax(9rem, 1fr)); gap: 0.4rem; font-size: max(0.74rem, min(3.6cqh, 5.8cqw)); }
      .fb-game { border: 1px solid var(--line); border-radius: 0.6rem; padding: 0.25em 0.55em; background: var(--bg); }
      .fb-game.mine { border-color: var(--accent); }
      .fb-side { display: flex; gap: 0.5em; align-items: baseline; padding: 0.08em 0; }
      .fb-team { flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fb-pts { font-variant-numeric: tabular-nums; font-weight: 600; }
      .fb-side.behind { color: var(--muted); }
      .fb-side.behind .fb-pts { font-weight: 400; }
      .fb-team.mine { color: var(--accent); }
      .fb-full { display: flex; flex-direction: column; gap: 1rem; }
      .fb-full .fb { grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr)); gap: 0.7rem; font-size: 1.1rem; }
      .fb-full .fb-game { padding: 0.6em 0.8em; }
    `,
    render(context) {
      const { body, settings, refresh, load, number, setTitle, maximized } = context;
      const pages = depth(context);
      refresh(30, async () => {
        const info = await league(load, settings);
        setTitle(`Week ${info.week}`);
        const pairs = games(await weekMatchups(load, info), info);
        if (!pairs.length) {
          body.replaceChildren(message(`No games in week ${info.week}`));
          return;
        }
        // Filling the screen, each side also names its top scorer, and each
        // game opens both line-ups.
        const top = (side) => (side.starters ?? []).map((id, index) => [id, side.starters_points?.[index] ?? 0]).sort((a, b) => b[1] - a[1])[0];
        const names = maximized ? await playerNames(load, pairs.flat().map((side) => top(side)?.[0]).filter(Boolean)) : new Map();
        const grid = element("div", "fb");
        for (const pair of pairs) {
          const [first, second] = pair;
          const mine = info.teams.get(first.roster_id)?.mine ? " mine" : "";
          const card = element(maximized ? "button" : "div", `${maximized ? "fy-tap " : ""}fb-game${mine}`);
          if (maximized) {
            card.type = "button";
            card.addEventListener("click", () => pages.matchup(info, info.weekNumber, first.roster_id, second?.roster_id));
          }
          for (const side of [first, second]) {
            if (!side) continue;
            const team = info.teams.get(side.roster_id);
            const other = side === first ? second : first;
            const row = element("div", `fb-side${(side.points ?? 0) < (other?.points ?? 0) ? " behind" : ""}`);
            const points = element("span", "fb-pts");
            points.append(number(String(side.roster_id), side.points ?? 0, { format: POINTS, flash: true }));
            row.append(element("span", `fb-team${team?.mine ? " mine" : ""}`, team ? `${team.name} (${record(team)})` : "Unknown"), points);
            card.append(row);
            const best = maximized ? top(side) : undefined;
            if (best) card.append(element("div", "fy-more", best[1] > 0 ? `Top: ${names.get(best[0])?.full ?? "Unknown"} ${best[1].toFixed(2)}` : "No points yet"));
          }
          grid.append(card);
        }
        if (!maximized) return body.replaceChildren(grid);
        const scores = pairs.flat().map((side) => [info.teams.get(side.roster_id)?.name ?? "Unknown", side.points ?? 0]).sort((a, b) => b[1] - a[1]);
        const closest = pairs.filter((pair) => pair[1] && (pair[0].points > 0 || pair[1].points > 0)).sort((a, b) => Math.abs(a[0].points - a[1].points) - Math.abs(b[0].points - b[1].points))[0];
        const started = scores.some(([, points]) => points > 0);
        const full = element("div", "fb-full");
        full.append(
          facts([
            ["Highest score", started ? `${scores[0][0]} · ${scores[0][1].toFixed(2)}` : undefined],
            ["Lowest score", started ? `${scores.at(-1)[0]} · ${scores.at(-1)[1].toFixed(2)}` : undefined],
            ["Closest game", started && closest ? `${info.teams.get(closest[0].roster_id)?.name} and ${info.teams.get(closest[1].roster_id)?.name} · ${Math.abs(closest[0].points - closest[1].points).toFixed(2)} apart` : undefined],
            ["Games", String(pairs.length)],
          ]),
          grid,
        );
        body.replaceChildren(full);
      });
    },
  });

  // ---- Standings ----

  registerWidget("fantasy-standings", {
    name: "Fantasy standings",
    description: "Your Sleeper league's table: record and points, with the playoff line. Tap for every column, then a team for its line-up and season.",
    accent: "var(--mauve)",
    title: "Standings",
    size: [3, 5],
    settings: SETTINGS,
    styles: `
      .fs .list-row.fs-mine { color: var(--accent); font-weight: 600; }
      .fs .list-row.fs-cut { border-bottom: 1px dashed var(--accent); }
      .fs-table tr.fs-mine td { color: var(--accent); font-weight: 600; }
      .fs-table tr.fs-cut td { border-bottom: 1px dashed var(--accent); }
      .fs-table td:not(:nth-child(2)), .fs-table th:not(:nth-child(2)) { text-align: right; font-variant-numeric: tabular-nums; }
      .fs-table tr, .fp-table tr { cursor: pointer; }
    `,
    render(context) {
      const { body, settings, refresh, load, setTitle, maximized } = context;
      const pages = depth(context);
      refresh(60, async () => {
        const info = await league(load, settings);
        const cut = info.playoffTeams;
        setTitle(cut ? `Standings · top ${cut} in` : "Standings");
        const bubble = info.ranked[cut - 1];
        if (maximized) {
          const table = element("table", "detail-table fs-table");
          const head = element("tr");
          head.append(...["#", "Team", "Record", "Back", "For", "Against", "Max", "Streak", "Waiver"].map((text) => element("th", "", text)));
          table.append(head);
          info.ranked.forEach((team, index) => {
            const row = element("tr", `${team.mine ? "fs-mine" : ""}${index + 1 === cut ? " fs-cut" : ""}`);
            const back = bubble && index >= cut ? ((bubble.wins - team.wins + team.losses - bubble.losses) / 2).toFixed(1) : "";
            row.append(
              ...[String(index + 1), teamButton(team), record(team), back, team.pointsFor.toFixed(1), team.pointsAgainst.toFixed(1), team.maxPoints.toFixed(1), team.streak, String(team.waiver ?? "")].map((part) => {
                const cell = element("td");
                cell.append(part);
                return cell;
              }),
            );
            // The whole row opens the team, not just its name.
            row.addEventListener("click", () => pages.team(team));
            table.append(row);
          });
          body.replaceChildren(table);
          return;
        }
        const wrap = element("div", "fs");
        wrap.append(
          ...info.ranked.map((team, index) => {
            const row = listRow({ figure: String(index + 1), main: team.name, aside: record(team) });
            if (team.mine) row.classList.add("fs-mine");
            if (index + 1 === cut && index < info.ranked.length - 1) row.classList.add("fs-cut");
            return row;
          }),
        );
        body.replaceChildren(wrap);
      });
    },
  });

  // ---- Power rankings ----

  registerWidget("fantasy-power", {
    name: "Fantasy power rankings",
    description: "Every team ranked by its all-play record: how it would have done against everyone, every week, and how lucky it has been. Tap for every column, then a team.",
    accent: "var(--mauve)",
    title: "Power rankings",
    size: [4, 8],
    settings: SETTINGS,
    styles: `
      .fp .list-row.fp-mine { color: var(--accent); font-weight: 600; }
      .fp .fp-lucky .aside { color: var(--green); }
      .fp .fp-unlucky .aside { color: var(--red); }
      .fp-table tr.fp-mine td { color: var(--accent); font-weight: 600; }
      .fp-table td:not(:nth-child(2)), .fp-table th:not(:nth-child(2)) { text-align: right; font-variant-numeric: tabular-nums; }
    `,
    render(context) {
      const { body, settings, refresh, load, setTitle, maximized } = context;
      const pages = depth(context);
      refresh(60, async () => {
        const info = await league(load, settings);
        const done = finished(await seasonWeeks(load, info), info);
        if (!done.length) {
          body.replaceChildren(message("No weeks played yet"));
          return;
        }
        setTitle(`Power rankings · ${done.length} weeks`);
        const tally = allPlay(done);
        const ranked = [...info.teams.values()]
          .map((team) => ({ team, ...(tally.get(team.id) ?? NO_TALLY) }))
          .sort((a, b) => b.wins / (b.wins + b.losses || 1) - a.wins / (a.wins + a.losses || 1) || b.total - a.total);
        if (maximized) {
          const table = element("table", "detail-table fp-table");
          const head = element("tr");
          head.append(...["#", "Team", "All-play", "Win %", "Record", "Luck", "Per week", "Best"].map((text) => element("th", "", text)));
          table.append(head);
          ranked.forEach((entry, index) => {
            const row = element("tr", entry.team.mine ? "fp-mine" : "");
            row.append(
              ...[
                String(index + 1),
                teamButton(entry.team),
                `${entry.wins}-${entry.losses}`,
                `${Math.round((entry.wins / (entry.wins + entry.losses || 1)) * 100)}%`,
                record(entry.team),
                signed(entry.team.wins - entry.expected),
                entry.games ? (entry.total / entry.games).toFixed(1) : "–",
                entry.best.toFixed(1),
              ].map((part) => {
                const cell = element("td");
                cell.append(part);
                return cell;
              }),
            );
            row.addEventListener("click", () => pages.team(entry.team));
            table.append(row);
          });
          body.replaceChildren(table, element("p", "muted", "All-play: the record a team would have if it played every other team every week. Luck: real wins minus the wins all-play expects."));
          return;
        }
        const wrap = element("div", "fp");
        wrap.append(
          ...ranked.map((entry, index) => {
            const luck = entry.team.wins - entry.expected;
            const row = listRow({ figure: String(index + 1), main: entry.team.name, aside: `${entry.wins}-${entry.losses} · luck ${signed(luck)}` });
            if (entry.team.mine) row.classList.add("fp-mine");
            if (luck >= 1) row.classList.add("fp-lucky");
            if (luck <= -1) row.classList.add("fp-unlucky");
            return row;
          }),
        );
        body.replaceChildren(wrap);
      });
    },
  });

  // ---- League activity ----

  registerWidget("fantasy-activity", {
    name: "Fantasy league activity",
    description: "Adds, drops, waiver claims and trades in your Sleeper league over the last two weeks. Tap for the last month, then a move for its players and teams.",
    accent: "var(--mauve)",
    title: "League activity",
    size: [4, 8],
    settings: [...SETTINGS, { key: "count", label: "Moves", type: "number", default: 12 }],
    styles: `
      .fa { display: flex; flex-direction: column; font-size: max(0.78rem, min(3.4cqh, 4.2cqw)); }
      .fa-move { display: grid; grid-template-columns: auto 1fr; gap: 0.1em 0.6em; padding: 0.45em 0; border-bottom: 1px solid var(--line); }
      .fa-move > .icon { grid-row: span 3; color: var(--accent); font-size: 1.15em; margin-top: 0.1em; }
      .fa-head { color: var(--muted); font-size: 0.8em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fa-head b { color: var(--text); font-weight: 600; }
      .fa-head.mine b { color: var(--accent); }
      .fa-add { color: var(--green); }
      .fa-drop { color: var(--red); }
      .fa-line { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fa-line span { color: var(--muted); font-size: 0.8em; }
      .fa-full { display: flex; flex-direction: column; gap: 1rem; }
      .fa-full .fa { font-size: 1.1rem; }
    `,
    render(context) {
      const { body, settings, refresh, load, setTitle, maximized } = context;
      const pages = depth(context);
      refresh(60, async () => {
        const info = await league(load, settings);
        // Two weeks in the tile; the last four, and many more moves, filling the screen.
        const back = maximized ? 4 : 2;
        const weeks = Array.from({ length: back }, (_, index) => info.weekNumber - index).filter((week) => week >= 1);
        const lists = await Promise.all(weeks.map((week) => load("sleeper_transactions", { league: info.id, week: String(week) })));
        const all = lists
          .flatMap((list) => (Array.isArray(list) ? list : []))
          .filter((move) => move.status === "complete")
          .sort((a, b) => (b.status_updated ?? b.created) - (a.status_updated ?? a.created));
        const moves = all.slice(0, maximized ? 50 : settings.count);
        setTitle("League activity");
        if (!moves.length) {
          body.replaceChildren(message(`No moves in the last ${back === 2 ? "two" : "four"} weeks`));
          return;
        }
        const names = await playerNames(load, moves.flatMap((move) => [...Object.keys(move.adds ?? {}), ...Object.keys(move.drops ?? {})]));
        const label = (id) => {
          const player = names.get(id);
          const line = element("span", "", "");
          line.textContent = player?.position && player.position !== "DEF" ? ` ${player.position} ${player.team ?? ""}` : "";
          return [player?.full ?? "Unknown", line];
        };
        const wrap = element("div", "fa");
        for (const move of moves) {
          const [iconName, kind] = MOVES[move.type] ?? ["repeat", "Move"];
          const teams = (move.roster_ids ?? []).map((id) => info.teams.get(id)).filter(Boolean);
          const entry = element(maximized ? "button" : "div", maximized ? "fy-tap fa-move" : "fa-move");
          if (maximized) {
            entry.type = "button";
            entry.addEventListener("click", () => pages.move(move, info));
          }
          entry.append(icon(iconName));
          const head = element("div", `fa-head${teams.some((team) => team.mine) ? " mine" : ""}`);
          head.append(element("b", "", teams.map((team) => team.name).join(" and ") || "A team"));
          const bid = move.settings?.waiver_bid;
          head.append(` · ${kind}${bid !== undefined ? ` $${bid}` : ""} · ${ago(move.status_updated ?? move.created)}`);
          entry.append(head);
          const lines = element("div");
          for (const [id, roster] of Object.entries(move.adds ?? {})) {
            const line = element("div", "fa-line fa-add");
            line.append(move.type === "trade" ? `${info.teams.get(roster)?.name ?? "?"} gets ` : "+ ", ...label(id));
            lines.append(line);
          }
          if (move.type !== "trade") {
            for (const id of Object.keys(move.drops ?? {})) {
              const line = element("div", "fa-line fa-drop");
              line.append("− ", ...label(id));
              lines.append(line);
            }
          }
          for (const budget of move.waiver_budget ?? []) {
            lines.append(element("div", "fa-line fa-add", `${info.teams.get(budget.receiver)?.name ?? "?"} gets $${budget.amount} of waiver budget`));
          }
          for (const pick of move.draft_picks ?? []) {
            lines.append(element("div", "fa-line fa-add", `${info.teams.get(pick.owner_id)?.name ?? "?"} gets a ${pick.season} round ${pick.round} pick`));
          }
          entry.append(lines);
          wrap.append(entry);
        }
        if (!maximized) return body.replaceChildren(wrap);
        // Who has been busiest, above the list.
        const busy = new Map();
        for (const move of all) for (const id of move.roster_ids ?? []) busy.set(id, (busy.get(id) ?? 0) + 1);
        const busiest = [...busy].sort((a, b) => b[1] - a[1])[0];
        const kinds = (type) => all.filter((move) => move.type === type).length;
        const full = element("div", "fa-full");
        full.append(
          facts([
            [`Moves in ${weeks.length} weeks`, String(all.length)],
            ["Free agents", String(kinds("free_agent"))],
            ["Waiver claims", String(kinds("waiver"))],
            ["Trades", String(kinds("trade"))],
            ["Busiest", busiest ? `${info.teams.get(busiest[0])?.name ?? "A team"} · ${busiest[1]}` : undefined],
          ]),
          wrap,
        );
        body.replaceChildren(full);
      });
    },
  });

  // ---- Trending players ----

  registerWidget("fantasy-trending", {
    name: "Fantasy trending players",
    description: "The players most added (or dropped) across Sleeper in the last day, and who has them in your league. Tap to switch between the two, then a player for his season.",
    accent: "var(--mauve)",
    title: "Trending",
    size: [4, 4],
    settings: [
      ...SETTINGS,
      { key: "direction", label: "Show", type: "select", default: "add", options: [["add", "Most added"], ["drop", "Most dropped"]] },
      { key: "count", label: "Players", type: "number", default: 10 },
    ],
    styles: `
      .ft-where { display: block; color: var(--muted); font-size: 0.75em; }
      .ft .ft-free .ft-where { color: var(--green); }
      .ft .ft-mine .ft-where { color: var(--accent); }
      .ft-full { display: flex; flex-direction: column; gap: 0.9rem; }
    `,
    render(context) {
      const { body, settings, refresh, load, setTitle, maximized, toast } = context;
      const pages = depth(context);
      // Which list the full screen shows, once one has been picked there.
      let picked = null;
      const draw = async () => {
        const direction = (maximized && picked) || (settings.direction === "drop" ? "drop" : "add");
        const info = await league(load, settings);
        // Filling the screen: everyone the source sends, each with this week's projection.
        const list = (await load("sleeper_trending", { direction })).slice(0, maximized ? 50 : settings.count);
        const projected = maximized ? await projections(load, list.map((entry) => entry.player_id), info) : new Map();
        setTitle(direction === "add" ? "Most added today" : "Most dropped today");
        const names = await playerNames(load, list.map((entry) => entry.player_id));
        const wrap = element("div", "ft");
        wrap.append(
          ...list.map((entry, index) => {
            const player = names.get(entry.player_id);
            const holder = info.teams.get(info.holder.get(entry.player_id));
            const where = holder ? (holder.mine ? "Yours" : holder.name) : "Free agent";
            const moved = `${direction === "add" ? "+" : "−"}${compact.format(entry.count)}`;
            const projection = projected.get(entry.player_id);
            const row = listRow({
              figure: String(index + 1),
              main: `${player?.full ?? "Unknown"}${player?.position && player.position !== "DEF" ? ` · ${player.position} ${player.team ?? ""}` : ""}`,
              aside: projection !== undefined ? `proj ${projection.toFixed(1)} · ${moved}` : moved,
              clamp: false,
              onTap: maximized
                ? () => pages.player(entry.player_id, player?.full, [[direction === "add" ? "Added in the last day" : "Dropped in the last day", `${new Intl.NumberFormat().format(entry.count)} teams`]])
                : undefined,
            });
            // Who has him in this league goes under his name, where there is
            // room for it; beside the count it squeezed the name to nothing.
            row.querySelector(".grow").append(element("span", "ft-where", where));
            row.classList.add(holder ? (holder.mine ? "ft-mine" : "ft-held") : "ft-free");
            return row;
          }),
        );
        if (!maximized) return body.replaceChildren(wrap);
        const full = element("div", "ft-full");
        full.append(
          choice([["add", "Most added"], ["drop", "Most dropped"]], direction, (value) => {
            picked = value;
            draw().catch((error) => toast(error.message));
          }),
          wrap,
        );
        body.replaceChildren(full);
      };
      refresh(600, draw);
    },
  });

  // ---- Playoff bracket ----

  registerWidget("fantasy-bracket", {
    name: "Fantasy playoff bracket",
    description: "Your Sleeper league's playoff bracket, round by round. Tap for each team's record, then a game for the two teams compared.",
    accent: "var(--mauve)",
    title: "Playoffs",
    size: [4, 4],
    settings: SETTINGS,
    styles: `
      .fk { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 0.5rem; height: 100%; font-size: max(0.7rem, min(4.2cqh, 3.3cqw)); }
      .fk-round { display: flex; flex-direction: column; justify-content: space-around; gap: 0.35rem; min-width: 0; }
      .fk-title { color: var(--muted); font-size: 0.8em; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; }
      .fk-game { border: 1px solid var(--line); border-radius: 0.5rem; padding: 0.2em 0.45em; background: var(--bg); }
      .fk-game.mine { border-color: var(--accent); }
      .fk-place { color: var(--muted); font-size: 0.75em; }
      .fk-team { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .fk-team.tbd { font-size: 0.85em; }
      .fk-team.tbd { color: var(--muted); font-style: italic; }
      .fk-team.won { font-weight: 700; }
      .fk-team.lost { color: var(--muted); text-decoration: line-through; }
      .fk-team.mine { color: var(--accent); }
      .fk-seed { color: var(--muted); font-size: 0.8em; margin-right: 0.3em; }
      .fk.full { font-size: 1.05rem; gap: 0.9rem; }
      .fk.full .fk-game { padding: 0.5em 0.7em; }
      .fk-record { float: right; margin-left: 0.5em; color: var(--muted); font-size: 0.8em; font-weight: 400; }
    `,
    render(context) {
      const { body, settings, refresh, load, setTitle, maximized } = context;
      const pages = depth(context);
      refresh(120, async () => {
        const info = await league(load, settings);
        const bracket = await load("sleeper_bracket", { league: info.id });
        if (!Array.isArray(bracket) || !bracket.length) {
          body.replaceChildren(message("No bracket yet"));
          return;
        }
        setTitle(info.weekNumber < info.playoffStart ? "Playoffs · if it ended today" : "Playoffs");
        const seed = new Map(info.ranked.map((team, index) => [team.id, index + 1]));
        const rounds = new Map();
        for (const game of bracket) {
          if (!rounds.has(game.r)) rounds.set(game.r, []);
          rounds.get(game.r).push(game);
        }
        // Filling the screen, each team shows its record and each game opens.
        const wrap = element("div", maximized ? "fk full" : "fk");
        for (const [round, list] of [...rounds].sort((a, b) => a[0] - b[0])) {
          const column = element("div", "fk-round");
          column.append(element("div", "fk-title", `Week ${info.playoffStart + round - 1}`));
          for (const game of list.sort((a, b) => (a.p ?? 0) - (b.p ?? 0) || a.m - b.m)) {
            const box = element(maximized ? "button" : "div", maximized ? "fy-tap fk-game" : "fk-game");
            if (maximized) {
              box.type = "button";
              box.addEventListener("click", () => pages.game(info, game));
            }
            if (PLACES[game.p]) box.append(element("div", "fk-place", PLACES[game.p]));
            for (const slot of ["t1", "t2"]) {
              const id = game[slot];
              const from = game[`${slot}_from`];
              const team = info.teams.get(id);
              if (!team) {
                // Short enough to fit a narrow column of the bracket.
                const where = from?.w ? `Winner, game ${from.w}` : from?.l ? `Loser, game ${from.l}` : "Undecided";
                box.append(element("div", "fk-team tbd", where));
                continue;
              }
              const state = game.w ? (game.w === id ? " won" : " lost") : "";
              const line = element("div", `fk-team${state}${team.mine ? " mine" : ""}`);
              if (maximized) line.append(element("span", "fk-record", `${record(team)} · ${team.pointsFor.toFixed(0)}`));
              line.append(element("span", "fk-seed", `#${seed.get(id) ?? "?"}`), team.name);
              if (team.mine) box.classList.add("mine");
              box.append(line);
            }
            column.append(box);
          }
          wrap.append(column);
        }
        body.replaceChildren(wrap);
      });
    },
  });
}
