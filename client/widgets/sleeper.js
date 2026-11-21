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
{
  const POINTS = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  const SETTINGS = [
    { key: "username", label: "Sleeper username", type: "text", default: "", hint: "Blank for the one in the config" },
    { key: "league", label: "League", type: "text", default: "", hint: "Part of its name; blank for the first" },
  ];
  const NOT_STARTING = ["BN", "IR", "TAXI"];
  const SLOT_NAMES = { FLEX: "FLX", SUPER_FLEX: "SF", REC_FLEX: "W/T", WRRB_FLEX: "W/R", IDP_FLEX: "IDP" };
  // Where Sleeper and ESPN abbreviate a team differently.
  const ESPN_TEAM = { WAS: "WSH" };
  const dayTime = new Intl.DateTimeFormat([], { weekday: "short", hour: "numeric", minute: "2-digit" });

  const decimal = (whole, hundredths) => (whole ?? 0) + (hundredths ?? 0) / 100;
  const record = (team) => `${team.wins}-${team.losses}${team.ties ? `-${team.ties}` : ""}`;
  const signed = (value, digits = 1) => `${value > 0 ? "+" : value < 0 ? "−" : ""}${Math.abs(value).toFixed(digits)}`;
  const compact = new Intl.NumberFormat([], { notation: "compact", maximumFractionDigits: 1 });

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
    return {
      league: chosen,
      id,
      season,
      week,
      weekNumber: Number(week),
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

  // Every week of the season so far that has points in it, oldest first. The
  // current week is live; earlier weeks come from the slowly refreshed source.
  async function seasonWeeks(load, info) {
    const weeks = [];
    for (let week = info.startWeek; week <= info.weekNumber; week++) weeks.push(week);
    const lists = await Promise.all(
      weeks.map((week) =>
        week === info.weekNumber
          ? weekMatchups(load, info)
          : load("sleeper_matchups_past", { league: info.id, week: String(week) }).then((list) => (Array.isArray(list) ? list : [])),
      ),
    );
    return weeks
      .map((week, index) => ({ week, list: lists[index], live: week === info.weekNumber }))
      .filter(({ list }) => list.some((side) => (side.points ?? 0) > 0));
  }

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

  // This week's projected stats for each player, scored by the league's rules.
  async function projections(load, ids, info) {
    const projected = new Map();
    await Promise.all(
      [...new Set(ids)].map(async (id) => {
        if (!id || id === "0") return;
        try {
          const weeks = await load("sleeper_projection", { player: id, season: info.season });
          const stats = weeks?.[info.week]?.stats;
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

  // ---- This week's matchup ----

  registerWidget("fantasy-matchup", {
    name: "Fantasy matchup",
    description: "Your Sleeper matchup this week, live, slot by slot, with projections and each player's game. Tap for the benches.",
    accent: "var(--mauve)",
    title: "Matchup",
    size: [6, 8],
    settings: SETTINGS,
    styles: `
      .fm { display: flex; flex-direction: column; height: 100%; gap: min(2cqh, 0.8rem); }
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
    `,
    render({ body, settings, refresh, load, number, notice, setTitle, maximized }) {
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
        const bench = (side) => (side?.players ?? []).filter((id) => !(side.starters ?? []).includes(id));
        const ids = [...(me.starters ?? []), ...(them?.starters ?? [])];
        if (maximized) ids.push(...bench(me), ...bench(them));
        const [names, projected, found] = await Promise.all([playerNames(load, ids), projections(load, ids, info), nflGames(load)]);

        // A player's points so far plus what is projected for the rest of their game.
        const game = (id) => gameFor(found, names.get(id)?.team);
        const outlook = (id, points) => (id && id !== "0" ? points + (projected.get(id) ?? 0) * stillToPlay(found, game(id)) : 0);
        const totals = (side) => {
          const starters = side?.starters ?? [];
          return {
            projected: starters.reduce((sum, id, index) => sum + outlook(id, side.starters_points?.[index] ?? 0), 0),
            toPlay: starters.filter((id) => id !== "0" && found.size && game(id)?.state === "pre").length,
            playing: starters.filter((id) => game(id)?.state === "in").length,
          };
        };
        const mine = totals(me);
        const theirs = totals(them);
        const myPoints = me.points ?? 0;
        const theirPoints = them?.points ?? 0;

        const side = (matchup, team, sideClass, ahead, outlookTotals) => {
          const wrap = element("div", `fm-side ${sideClass}${ahead ? " ahead" : ""}`);
          const score = element("div", "fm-score");
          score.append(number(`total:${sideClass}`, matchup?.points ?? 0, { format: POINTS, flash: true }));
          wrap.append(
            element("div", "fm-team", team?.name ?? "Bye"),
            score,
            element("div", "fm-small", `Projected ${outlookTotals.projected.toFixed(1)}`),
            element("div", "fm-small", team ? `${record(team)}${team.streak ? ` · ${team.streak}` : ""}` : ""),
          );
          return wrap;
        };
        const head = element("div", "fm-head");
        head.append(
          side(me, info.mine, "left", myPoints > theirPoints, mine),
          element("div", "fm-vs", "vs"),
          side(them, info.teams.get(them?.roster_id), "right", theirPoints > myPoints, theirs),
        );

        // Projected share of the points, as a bar.
        const bar = element("div", "fm-bar");
        const mySpan = element("span", "mine");
        const theirSpan = element("span", "theirs");
        mySpan.style.flexGrow = String(Math.max(mine.projected, 0.01));
        theirSpan.style.flexGrow = String(Math.max(theirs.projected, 0.01));
        bar.append(mySpan, theirSpan);
        const lean = mine.projected - theirs.projected;
        const playLine = (totals) => [`${totals.toPlay} yet to play`, totals.playing ? `${totals.playing} playing` : ""].filter(Boolean).join(" · ");
        const odds = element("div", "fm-odds");
        odds.append(
          element("span", "", found.size ? playLine(mine) : ""),
          element("span", "", lean === 0 ? "Even" : `${lean > 0 ? "You" : "They"} by ${Math.abs(lean).toFixed(1)} projected`),
          element("span", "", found.size ? playLine(theirs) : ""),
        );

        const rows = element("div", "fm-rows");
        const playerCell = (id, sideClass) => {
          const cell = element("div", `fm-name ${sideClass}`);
          if (id === undefined) return cell;
          const player = names.get(id);
          const line = element("div", "fm-line");
          line.append(element("span", "fm-player", player?.short ?? "Unknown"));
          const tag = injuryTag(player?.injury);
          if (tag) line.append(element("span", "fm-injury", tag));
          const where = player?.position ? [player.position === "DEF" ? "" : `${player.position} ${player.team ?? ""}`.trim(), gameText(found, game(id))].filter(Boolean).join(" · ") : "";
          cell.append(line, element("div", `fm-status${game(id)?.state === "in" ? " live" : ""}`, where));
          return cell;
        };
        const pointsCell = (key, id, points, other, sideClass) => {
          const cell = element("div", `fm-pts ${sideClass}${points < other ? " behind" : ""}`);
          const main = element("div");
          main.append(number(key, points, { format: POINTS, flash: true }));
          const projection = projected.get(id);
          cell.append(main, element("div", "fm-proj", id && id !== "0" && projection !== undefined ? `proj ${projection.toFixed(1)}` : ""));
          return cell;
        };
        const addRow = (key, slot, leftId, leftPts, rightId, rightPts) => {
          rows.append(
            playerCell(leftId, "left"),
            pointsCell(`${key}:l`, leftId, leftPts, rightPts, "left"),
            element("div", "fm-slot", slot),
            pointsCell(`${key}:r`, rightId, rightPts, leftPts, "right"),
            playerCell(rightId, "right"),
          );
        };
        const slots = (info.league.roster_positions ?? []).filter((slot) => !NOT_STARTING.includes(slot));
        const count = Math.max(me.starters?.length ?? 0, them?.starters?.length ?? 0);
        for (let index = 0; index < count; index++) {
          const slot = slots[index] ?? "";
          addRow(`s${index}`, SLOT_NAMES[slot] ?? slot, me.starters?.[index], me.starters_points?.[index] ?? 0, them?.starters?.[index], them?.starters_points?.[index] ?? 0);
        }
        if (maximized) {
          rows.append(element("div", "fm-section", "Bench"));
          const myBench = bench(me);
          const theirBench = bench(them);
          for (let index = 0; index < Math.max(myBench.length, theirBench.length); index++) {
            const left = myBench[index];
            const right = theirBench[index];
            addRow(`b${index}`, "BN", left, me.players_points?.[left] ?? 0, right, them?.players_points?.[right] ?? 0);
          }
        }

        const wrap = element("div", "fm");
        wrap.append(head, bar, odds, rows);
        body.replaceChildren(wrap);
        // Points going up on either side is the thing worth a glance.
        const total = `${myPoints}:${theirPoints}`;
        if (lastPoints !== null && lastPoints !== total) notice();
        lastPoints = total;
      });
    },
  });

  // ---- My season ----

  // Each team's all-play record over some weeks: how it would have done
  // playing every other team every week.
  function allPlay(weeks) {
    const tally = new Map();
    for (const { list } of weeks) {
      const scores = list.filter((side) => side.matchup_id != null).map((side) => [side.roster_id, side.points ?? 0]);
      for (const [id, points] of scores) {
        const entry = tally.get(id) ?? { wins: 0, losses: 0, expected: 0, total: 0, games: 0, best: 0 };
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

  registerWidget("fantasy-season", {
    name: "Fantasy season",
    description: "Your Sleeper season week by week: wins and losses, points for and against, and how you rank.",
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
    `,
    render({ body, settings, refresh, load, setTitle, maximized }) {
      refresh(60, async () => {
        const info = await league(load, settings);
        if (!info.mine) throw new Error("You have no team in this league");
        setTitle(`${info.mine.name} · season`);
        const weeks = await seasonWeeks(load, info);
        const rows = weeks.map(({ week, list, live }) => {
          const me = list.find((side) => side.roster_id === info.mine.id);
          const them = list.find((side) => side.matchup_id != null && side.matchup_id === me?.matchup_id && side.roster_id !== me.roster_id);
          const all = list.filter((side) => side.matchup_id != null).map((side) => side.points ?? 0).sort((a, b) => a - b);
          const median = all.length ? (all[Math.floor((all.length - 1) / 2)] + all[Math.ceil((all.length - 1) / 2)]) / 2 : 0;
          return { week, live, mine: me?.points ?? 0, theirs: them?.points ?? 0, median };
        });
        const done = weeks.filter((week) => !week.live && week.week < info.playoffStart);
        const tally = allPlay(done).get(info.mine.id);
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
          stat(record(info.mine), `Record · ${standing}${["th", "st", "nd", "rd"][standing % 10 > 3 || [11, 12, 13].includes(standing % 100) ? 0 : standing % 10]}`),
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
        const wrap = element("div", "fz");
        wrap.append(stats, chart);
        if (maximized) wrap.append(element("div", "fz-key", "Bars are your points (green won, red lost, mauve live). The line across each is your opponent; the dashed line is the league median."));
        body.replaceChildren(wrap);
      });
    },
  });

  // ---- The league's games this week ----

  registerWidget("fantasy-scoreboard", {
    name: "Fantasy scoreboard",
    description: "Every game in your Sleeper league this week, live.",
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
    `,
    render({ body, settings, refresh, load, number, setTitle }) {
      refresh(30, async () => {
        const info = await league(load, settings);
        setTitle(`Week ${info.week}`);
        const pairs = games(await weekMatchups(load, info), info);
        if (!pairs.length) {
          body.replaceChildren(message(`No games in week ${info.week}`));
          return;
        }
        const grid = element("div", "fb");
        for (const pair of pairs) {
          const card = element("div", `fb-game${info.teams.get(pair[0].roster_id)?.mine ? " mine" : ""}`);
          const [first, second] = pair;
          for (const side of [first, second]) {
            if (!side) continue;
            const team = info.teams.get(side.roster_id);
            const other = side === first ? second : first;
            const row = element("div", `fb-side${(side.points ?? 0) < (other?.points ?? 0) ? " behind" : ""}`);
            const points = element("span", "fb-pts");
            points.append(number(String(side.roster_id), side.points ?? 0, { format: POINTS, flash: true }));
            row.append(element("span", `fb-team${team?.mine ? " mine" : ""}`, team ? `${team.name} (${record(team)})` : "Unknown"), points);
            card.append(row);
          }
          grid.append(card);
        }
        body.replaceChildren(grid);
      });
    },
  });

  // ---- Standings ----

  registerWidget("fantasy-standings", {
    name: "Fantasy standings",
    description: "Your Sleeper league's table: record and points, with the playoff line. Tap for every column.",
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
    `,
    render({ body, settings, refresh, load, setTitle, maximized }) {
      refresh(300, async () => {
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
              ...[String(index + 1), team.name, record(team), back, team.pointsFor.toFixed(1), team.pointsAgainst.toFixed(1), team.maxPoints.toFixed(1), team.streak, String(team.waiver ?? "")].map((text) =>
                element("td", "", text),
              ),
            );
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
    description: "Every team ranked by its all-play record: how it would have done against everyone, every week, and how lucky it has been.",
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
    render({ body, settings, refresh, load, setTitle, maximized }) {
      refresh(600, async () => {
        const info = await league(load, settings);
        const done = (await seasonWeeks(load, info)).filter((week) => !week.live && week.week < info.playoffStart);
        if (!done.length) {
          body.replaceChildren(message("No weeks played yet"));
          return;
        }
        setTitle(`Power rankings · ${done.length} weeks`);
        const tally = allPlay(done);
        const ranked = [...info.teams.values()]
          .map((team) => ({ team, ...(tally.get(team.id) ?? { wins: 0, losses: 0, expected: 0, total: 0, games: 0, best: 0 }) }))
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
                entry.team.name,
                `${entry.wins}-${entry.losses}`,
                `${Math.round((entry.wins / (entry.wins + entry.losses || 1)) * 100)}%`,
                record(entry.team),
                signed(entry.team.wins - entry.expected),
                entry.games ? (entry.total / entry.games).toFixed(1) : "–",
                entry.best.toFixed(1),
              ].map((text) => element("td", "", text)),
            );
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

  const MOVES = { trade: ["arrow-left-right", "Trade"], waiver: ["gavel", "Waiver claim"], free_agent: ["user-plus", "Free agent"], commissioner: ["repeat", "Commissioner"] };

  registerWidget("fantasy-activity", {
    name: "Fantasy league activity",
    description: "Adds, drops, waiver claims and trades in your Sleeper league over the last two weeks.",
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
    `,
    render({ body, settings, refresh, load, setTitle }) {
      refresh(300, async () => {
        const info = await league(load, settings);
        const weeks = [info.weekNumber, info.weekNumber - 1].filter((week) => week >= 1);
        const lists = await Promise.all(weeks.map((week) => load("sleeper_transactions", { league: info.id, week: String(week) })));
        const moves = lists
          .flatMap((list) => (Array.isArray(list) ? list : []))
          .filter((move) => move.status === "complete")
          .sort((a, b) => (b.status_updated ?? b.created) - (a.status_updated ?? a.created))
          .slice(0, settings.count);
        setTitle("League activity");
        if (!moves.length) {
          body.replaceChildren(message("No moves in the last two weeks"));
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
          const entry = element("div", "fa-move");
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
        body.replaceChildren(wrap);
      });
    },
  });

  // ---- Trending players ----

  registerWidget("fantasy-trending", {
    name: "Fantasy trending players",
    description: "The players most added (or dropped) across Sleeper in the last day, and who has them in your league.",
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
    `,
    render({ body, settings, refresh, load, setTitle }) {
      refresh(1800, async () => {
        const direction = settings.direction === "drop" ? "drop" : "add";
        const info = await league(load, settings);
        const list = (await load("sleeper_trending", { direction })).slice(0, settings.count);
        setTitle(direction === "add" ? "Most added today" : "Most dropped today");
        const names = await playerNames(load, list.map((entry) => entry.player_id));
        const wrap = element("div", "ft");
        wrap.append(
          ...list.map((entry, index) => {
            const player = names.get(entry.player_id);
            const holder = info.teams.get(info.holder.get(entry.player_id));
            const where = holder ? (holder.mine ? "Yours" : holder.name) : "Free agent";
            const row = listRow({
              figure: String(index + 1),
              main: `${player?.full ?? "Unknown"}${player?.position && player.position !== "DEF" ? ` · ${player.position} ${player.team ?? ""}` : ""}`,
              aside: `${direction === "add" ? "+" : "−"}${compact.format(entry.count)}`,
              clamp: false,
            });
            // Who has him in this league goes under his name, where there is
            // room for it; beside the count it squeezed the name to nothing.
            row.querySelector(".grow").append(element("span", "ft-where", where));
            row.classList.add(holder ? (holder.mine ? "ft-mine" : "ft-held") : "ft-free");
            return row;
          }),
        );
        body.replaceChildren(wrap);
      });
    },
  });

  // ---- Playoff bracket ----

  const PLACES = { 1: "Championship", 3: "Third place", 5: "Fifth place", 7: "Seventh place" };

  registerWidget("fantasy-bracket", {
    name: "Fantasy playoff bracket",
    description: "Your Sleeper league's playoff bracket, round by round.",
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
    `,
    render({ body, settings, refresh, load, setTitle }) {
      refresh(600, async () => {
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
        const wrap = element("div", "fk");
        for (const [round, list] of [...rounds].sort((a, b) => a[0] - b[0])) {
          const column = element("div", "fk-round");
          column.append(element("div", "fk-title", `Week ${info.playoffStart + round - 1}`));
          for (const game of list.sort((a, b) => (a.p ?? 0) - (b.p ?? 0) || a.m - b.m)) {
            const box = element("div", "fk-game");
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
