"use strict";
// Pokemon Champions ranked doubles, from the "champions_*" sources
// (championsbattledata.com: the game's own battle data, collected daily).
// Which Pokemon are used most and who is climbing, what players run on each
// one, and how a team of six stands against all that.
//
// The person's own team is the `team` setting of the "champions-team" widget
// on their dashboard, kept with the widgets' other records in the
// dashboard's companion file (dashboards/<name>.local.json), not the layout: six names separated by commas, or the whole team as a
// team builder writes it out (the Pokemon Showdown layout), which also holds
// each one's item, ability, nature, stat points and moves:
//   Sneasler @ White Herb
//   Ability: Unburden
//   EVs: 2 HP / 32 Atk / 32 Spe
//   Adamant Nature
//   - Close Combat
// with a blank line between one Pokemon and the next. A "Stats: 172 HP /
// 139 Atk / ..." line holds its stats as the game shows them. Several teams
// go one after another, each under a line naming it, "=== Team 2 ===", and
// the `shown` setting names the one on screen (the widget has a choice). Its `read` setting is
// the day the team was last read out of the game ("23 November"), shown
// under it; the "Read my team from the game" button asks Clank to do that
// again.
{
  const CREDIT = "Battle data from championsbattledata.com. Not an official Pokemon product.";
  const LISTED = 100;
  const MOVERS_FROM = 60;

  // What each attacking type does to each defending type, where it is not
  // ordinary damage: twice, half or none.
  const HITS = {
    Normal: { half: ["Rock", "Steel"], none: ["Ghost"] },
    Fire: { twice: ["Grass", "Ice", "Bug", "Steel"], half: ["Fire", "Water", "Rock", "Dragon"] },
    Water: { twice: ["Fire", "Ground", "Rock"], half: ["Water", "Grass", "Dragon"] },
    Electric: { twice: ["Water", "Flying"], half: ["Electric", "Grass", "Dragon"], none: ["Ground"] },
    Grass: { twice: ["Water", "Ground", "Rock"], half: ["Fire", "Grass", "Poison", "Flying", "Bug", "Dragon", "Steel"] },
    Ice: { twice: ["Grass", "Ground", "Flying", "Dragon"], half: ["Fire", "Water", "Ice", "Steel"] },
    Fighting: { twice: ["Normal", "Ice", "Rock", "Dark", "Steel"], half: ["Poison", "Flying", "Psychic", "Bug", "Fairy"], none: ["Ghost"] },
    Poison: { twice: ["Grass", "Fairy"], half: ["Poison", "Ground", "Rock", "Ghost"], none: ["Steel"] },
    Ground: { twice: ["Fire", "Electric", "Poison", "Rock", "Steel"], half: ["Grass", "Bug"], none: ["Flying"] },
    Flying: { twice: ["Grass", "Fighting", "Bug"], half: ["Electric", "Rock", "Steel"] },
    Psychic: { twice: ["Fighting", "Poison"], half: ["Psychic", "Steel"], none: ["Dark"] },
    Bug: { twice: ["Grass", "Psychic", "Dark"], half: ["Fire", "Fighting", "Poison", "Flying", "Ghost", "Steel", "Fairy"] },
    Rock: { twice: ["Fire", "Ice", "Flying", "Bug"], half: ["Fighting", "Ground", "Steel"] },
    Ghost: { twice: ["Psychic", "Ghost"], half: ["Dark"], none: ["Normal"] },
    Dragon: { twice: ["Dragon"], half: ["Steel"], none: ["Fairy"] },
    Dark: { twice: ["Psychic", "Ghost"], half: ["Fighting", "Dark", "Fairy"] },
    Steel: { twice: ["Ice", "Rock", "Fairy"], half: ["Fire", "Water", "Electric", "Steel"] },
    Fairy: { twice: ["Fighting", "Dragon", "Dark"], half: ["Fire", "Poison", "Steel"] },
  };

  // How hard a move of one type lands on a Pokemon of these types: 4, 2, 1,
  // a half, a quarter or nothing.
  function damage(attack, types) {
    return types.reduce((sofar, type) => {
      const hit = HITS[attack];
      if (hit.none?.includes(type)) return 0;
      return sofar * (hit.twice?.includes(type) ? 2 : hit.half?.includes(type) ? 0.5 : 1);
    }, 1);
  }

  // A name as the data source spells it in an address: letters and digits.
  const plain = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, "");

  // Every Pokemon in order of use now, each with where it stood as the season
  // before closed and how many places it has moved since (up is positive).
  async function standings(load) {
    const now = await load("champions_ranks");
    // The list of seasons runs "Current", this season, the one before, ...
    const earlier = now.seasons?.[2];
    let before = new Map();
    if (earlier) {
      const then = await load("champions_ranks", { champions_season: earlier }).catch(() => null);
      before = new Map((then?.ranks ?? []).map((entry) => [entry.id, entry.position]));
    }
    const ranks = now.ranks.map((entry) => {
      const was = before.get(entry.id);
      return { ...entry, was, moved: was ? was - entry.position : null };
    });
    return { ranks, earlier, season: now.seasons?.[1] };
  }

  // Where the data source keeps a Pokemon's picture. It files regional
  // forms and females under their spoken names ("Alolan Raichu").
  const REGIONS = { Alola: "Alolan", Hisui: "Hisuian", Galar: "Galarian", Paldea: "Paldean" };
  const PICTURES = "https://championsbattledata.com/pokemon_champions_assets/pokemon/";

  function pictureName(name) {
    const [base, ...rest] = String(name).split("-");
    if (REGIONS[rest[0]]) return [REGIONS[rest[0]], base, ...rest.slice(1)].join(" ");
    if (rest.length === 1 && rest[0] === "F") return `${base} Female`;
    return String(name);
  }

  // A Pokemon's picture. A form with no picture under its own name shows
  // the Pokemon's ordinary one (the male's, where the two are filed apart),
  // and one with none at all shows nothing.
  function sprite(name, className = "champ-sprite") {
    const image = element("img", className);
    const base = String(name).split("-")[0];
    const tries = [...new Set([pictureName(name), base, `${base} Male`])].map((file) => `${PICTURES}${encodeURIComponent(file)}.png`);
    image.alt = "";
    image.loading = "lazy";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => (tries.length ? (image.src = tries.shift()) : image.remove()));
    image.src = tries.shift();
    return image;
  }

  // A Pokemon's picture and name, for a row.
  function named(name) {
    const both = element("span", "champ-named");
    both.append(sprite(name), element("span", "clamp", name));
    return both;
  }

  // How far a Pokemon has moved since last season, as a small coloured mark.
  function movement(entry) {
    if (entry.moved === null) return element("span", "champ-new", "new");
    if (!entry.moved) return element("span", "muted", "–");
    const node = element("span", entry.moved > 0 ? "champ-up" : "champ-down");
    node.append(icon(entry.moved > 0 ? "trending-up" : "trending-down"), ` ${Math.abs(entry.moved)}`);
    return node;
  }

  // The form of a Pokemon that a name such as "Raichu-Alola" means, among the
  // forms its record lists ("Alolan"); the plain form when none fits.
  function formOf(forms, name) {
    const marks = String(name).toLowerCase().split("-").slice(1);
    const fits = (form) => {
      const words = String(form.form).toLowerCase().split(/\s+/);
      return marks.length && marks.every((mark) => words.some((word) => word.startsWith(mark)));
    };
    return forms.find(fits) ?? forms.find((form) => !form.form) ?? forms[0];
  }

  async function typesOf(load, entry) {
    const record = await load("champions_forms", { champions_name: entry.id });
    const form = formOf(record.forms ?? [], entry.name);
    return form ? { types: String(form.types).split("/"), stats: form.stats } : { types: [], stats: [] };
  }

  const STATS = ["HP", "Atk", "Def", "SpA", "SpD", "Spe"];

  // A row with a bar behind it as long as its share of players.
  function shareRow(name, share, note) {
    const row = element("div", "champ-share");
    const bar = element("div", "champ-bar");
    bar.style.width = `${Math.max(0, Math.min(100, share || 0))}%`;
    const words = element("span", "grow clamp", name);
    if (note) words.append(element("span", "muted", ` ${note}`));
    row.append(bar, words, element("span", "champ-figure", share || share === 0 ? `${share}%` : ""));
    return row;
  }

  function section(title, rows) {
    const part = element("div", "champ-section");
    part.append(element("div", "champ-heading", title), ...rows);
    return part;
  }

  // "23_11_2026" as seconds since 1970.
  function dayOf(text) {
    const [day, month, year] = String(text).split("_").map(Number);
    return Date.UTC(year, month - 1, day) / 1000;
  }

  // One Pokemon's page: where it stands, what players run on it, who it is
  // put beside, and its rank day by day. A teammate opens their own page.
  function pokemonPage(entry, context) {
    const { load, detail, chart } = context;
    return async (content) => {
      const [{ ranks, earlier }, sets, kind] = await Promise.all([
        standings(load),
        load("champions_pokemon", { champions_name: entry.id }),
        typesOf(load, entry).catch(() => ({ types: [], stats: [] })),
      ]);
      const stands = ranks.find((other) => other.id === entry.id);
      const of = (wanted) => (sets.rows ?? []).filter((row) => row.kind === wanted);
      const top = element("div", "champ-top");
      top.append(
        sprite(entry.called ?? entry.name, "champ-portrait"),
        facts([
          ["Doubles rank", stands ? `${stands.position} of ${ranks.length}` : "Not ranked"],
          [earlier ? `In season ${earlier}` : "Last season", stands?.was ? String(stands.was) : "Not ranked"],
          ["Types", kind.types.join(" / ")],
        ])
      );
      content.append(top);
      if (kind.stats.length) content.append(element("div", "champ-note", `Stats: ${kind.stats.map((value, at) => `${STATS[at]} ${value}`).join(", ")}`));

      // The chart's data is large and slow the first time, so the page is
      // shown without it and the chart takes its place when it comes.
      const columns = element("div", "champ-columns");
      load("champions_history", { champions_name: entry.id })
        .then((history) => {
          const days = (history.seasons ?? [])
            .flatMap((season) => season.days.map((day, at) => [dayOf(day), season.ranks[at]]))
            .filter(([, rank]) => rank)
            .sort((a, b) => a[0] - b[0]);
          if (days.length < 3) return;
          const graph = chart(`rank-${entry.id}`, {
            x: days.map(([day]) => day),
            axes: true,
            series: [{ label: "Doubles rank (1 is the most used)", values: days.map(([, rank]) => rank), colour: "accent" }],
          });
          graph.classList.add("champ-chart");
          columns.before(graph);
        })
        .catch(() => {});

      const spread = (row) => row.points.map((points, at) => (points ? `${STATS[at]} ${points}` : "")).filter(Boolean).join(" / ");
      const parts = [
        ["Moves", of("move").map((row) => shareRow(row.name, row.share))],
        ["Items", of("held_item").map((row) => shareRow(row.name, row.share))],
        ["Abilities", of("ability").map((row) => shareRow(row.name, row.share))],
        ["Natures", of("stat_alignment").slice(0, 5).map((row) => shareRow(row.name, row.share, row.up ? `+${row.up}, -${row.down}` : "neutral"))],
        ["Stat points", of("stat_points").slice(0, 5).map((row) => shareRow(spread(row) || "None spent", row.share))],
        [
          "Most often beside",
          of("teammate").map((row, at) => {
            const mate = ranks.find((other) => other.name === row.name);
            const open = mate ? () => detail(mate.name, pokemonPage(mate, context)) : undefined;
            return listRow({ figure: String(at + 1), main: named(row.name), aside: mate ? `rank ${mate.position}` : "", onTap: open });
          }),
        ],
      ];
      for (const [title, rows] of parts) if (rows.length) columns.append(section(title, rows));
      content.append(columns, element("div", "champ-note", `Shares are of players using ${entry.name} in ranked doubles. ${CREDIT}`));
    };
  }

  const STYLES = `
    .champ { display: flex; flex-direction: column; gap: 0.6rem; height: 100%; }
    .list-row:has(.champ-named) { align-items: center; }
    .champ-named { display: flex; align-items: center; gap: 0.5rem; min-width: 0; }
    .champ-sprite { flex: none; width: 1.9rem; height: 1.9rem; margin: -0.35rem 0; object-fit: contain; }
    .champ-top { display: flex; align-items: center; gap: 1.2rem; }
    .champ-top .facts { flex: 1; }
    .champ-portrait { flex: none; width: 6.5rem; height: 6.5rem; object-fit: contain; }
    .champ-steps { margin: 0.4rem 0 1.2rem; padding-left: 1.4rem; line-height: 1.6; }
    .champ-steps li { margin-bottom: 0.5rem; }
    .champ-buttons { display: flex; flex-wrap: wrap; gap: 0.6rem; }
    .champ-up { color: var(--green); font-weight: 600; white-space: nowrap; }
    .champ-down { color: var(--red); font-weight: 600; white-space: nowrap; }
    .champ-up svg, .champ-down svg { width: 0.9em; height: 0.9em; vertical-align: -0.1em; }
    .champ-new { color: var(--accent); font-weight: 600; }
    .champ-note { color: var(--muted); font-size: 0.75rem; line-height: 1.4; }
    .champ-chart { height: 11rem; margin: 0.8rem 0; }
    .champ-columns { display: grid; grid-template-columns: repeat(auto-fit, minmax(16rem, 1fr)); gap: 1rem 1.4rem; margin: 0.8rem 0; }
    .champ-heading .champ-sprite { margin: 0 0.4rem 0 0; vertical-align: middle; }
    .champ-heading { margin-bottom: 0.3rem; color: var(--muted); font-size: 0.75rem; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; }
    .champ-share { position: relative; display: flex; align-items: baseline; gap: 0.6rem; padding: 0.35rem 0.5rem; margin-bottom: 0.15rem; border-radius: 0.4rem; overflow: hidden; font-size: 0.9rem; }
    .champ-share > span { position: relative; }
    .champ-bar { position: absolute; inset: 0 auto 0 0; background: color-mix(in srgb, var(--accent) 22%, transparent); border-radius: 0.4rem; }
    .champ-figure { flex: none; color: var(--muted); font-variant-numeric: tabular-nums; }
    .champ-types { display: grid; grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr)); gap: 0.3rem 1.2rem; }
  `;

  const SHOWS = [
    ["top", "Most used"],
    ["rising", "Climbing"],
    ["falling", "Falling"],
  ];

  // The ranking in one of its three orders. Climbers and fallers are looked
  // for among the most used, where a move matters.
  function ordered(ranks, show) {
    if (show === "top") return ranks;
    const moved = ranks.slice(0, MOVERS_FROM).filter((entry) => (show === "rising" ? entry.moved === null || entry.moved > 0 : entry.moved < 0));
    const size = (entry) => (entry.moved === null ? MOVERS_FROM : Math.abs(entry.moved));
    return moved.sort((a, b) => size(b) - size(a));
  }

  registerWidget("champions-meta", {
    name: "Pokemon Champions doubles",
    description: "The most used Pokemon in ranked doubles, or the ones climbing or falling since last season. Tap one for what players run on it.",
    accent: "var(--mauve)",
    title: "Ranked doubles",
    size: [4, 8],
    settings: [
      { key: "show", label: "Show", type: "select", default: "top", options: SHOWS },
      { key: "count", label: "Rows", type: "number", default: 10 },
    ],
    styles: STYLES,
    render(context) {
      const { body, settings, refresh, load, detail, maximized, setTitle } = context;
      let show = settings.show;
      let held = null;
      const draw = () => {
        const wrap = element("div", "champ");
        if (maximized) {
          wrap.append(
            choice(SHOWS, show, (value) => {
              show = value;
              draw();
            })
          );
        }
        const list = ordered(held.ranks, show).slice(0, maximized ? LISTED : settings.count || 10);
        const rows = element("div");
        rows.append(...list.map((entry) => listRow({ figure: String(entry.position), main: named(entry.name), aside: movement(entry), onTap: () => detail(entry.name, pokemonPage(entry, context)) })));
        if (!list.length) rows.append(message("Nobody has moved yet this season"));
        wrap.append(rows);
        if (maximized) wrap.append(element("div", "champ-note", `The mark is how many places each has moved since season ${held.earlier ?? "before"} closed. ${CREDIT}`));
        body.replaceChildren(wrap);
      };
      refresh(900, async () => {
        held = await standings(load);
        setTitle({ top: "Ranked doubles", rising: "Climbing in doubles", falling: "Falling in doubles" }[settings.show]);
        draw();
      });
    },
  });

  // One Pokemon as a team builder writes it out: "Name @ Item" (the name may
  // be a nickname with the real one in brackets), then its ability, stat
  // points, nature and moves, a line each.
  function setOf(block) {
    const lines = block.split("\n").map((line) => line.trim()).filter(Boolean);
    const [first = "", item = ""] = lines[0].split(" @ ");
    const named = first.replace(/\s*\((M|F)\)\s*$/, "").trim();
    const set = { name: (named.match(/\(([^)]+)\)\s*$/)?.[1] ?? named).trim(), item: item.trim(), moves: [] };
    for (const line of lines.slice(1)) {
      const said = line.match(/^([A-Za-z ]+):\s*(.+)$/);
      if (line.startsWith("-")) set.moves.push(line.replace(/^-\s*/, ""));
      else if (/ Nature$/i.test(line)) set.nature = line.replace(/ Nature$/i, "");
      else if (said && /^ability$/i.test(said[1])) set.ability = said[2];
      else if (said && /^(evs|sps|stat points)$/i.test(said[1])) set.spread = said[2];
      else if (said && /^stats$/i.test(said[1])) set.stats = said[2];
    }
    return set;
  }

  // The team as its setting holds it: names alone, or each Pokemon written
  // out in full. Each member is matched to the ranking, a form of a Pokemon
  // the ranking does not list apart ("Charizard-Mega-Y") to the Pokemon.
  // The teams a setting holds: one with no name, or several, each under a
  // line such as "=== Team 2 ===".
  function teamsIn(text) {
    const teams = [];
    for (const line of String(text ?? "").replace(/\r/g, "").split("\n")) {
      const heading = line.match(/^\s*===\s*(.*?)\s*===\s*$/);
      if (heading) teams.push({ name: heading[1], text: "" });
      else if (teams.length) teams.at(-1).text += `${line}\n`;
      else if (line.trim()) teams.push({ name: "", text: `${line}\n` });
    }
    return teams.filter((team) => team.text.trim());
  }

  function teamOf(text, ranks) {
    const written = String(text ?? "").replace(/\r/g, "").trim();
    const full = /(^|\n)\s*-\s|\s@\s|(^|\n)Ability:/i.test(written);
    const sets = full ? written.split(/\n\s*\n/).map(setOf) : written.split(/[,\n]/).map((name) => ({ name: name.trim() }));
    const find = (name) => ranks.find((entry) => entry.id === plain(name) || plain(entry.name) === plain(name));
    return sets
      .filter((set) => set.name)
      .slice(0, 6)
      .map((set) => {
        const entry = find(set.name) ?? find(set.name.split("-")[0]);
        return entry ? { ...entry, set: full ? set : null, called: set.name } : { name: set.name, missing: true };
      });
  }

  // One member's own choices beside how many players of that Pokemon make
  // the same ones, and the common moves it is going without.
  function setSection(member, rows) {
    const shareOf = (kind, name) => rows.find((row) => row.kind === kind && plain(row.name) === plain(name))?.share;
    const line = (label, kind, name) => {
      if (!name) return null;
      const share = shareOf(kind, name);
      return shareRow(name, share, share === undefined ? `${label}, rarely run` : label);
    };
    const set = member.set;
    const mine = new Set(set.moves.map(plain));
    const without = rows.filter((row) => row.kind === "move" && row.share >= 40 && !mine.has(plain(row.name)));
    const lines = [line("item", "held_item", set.item), line("ability", "ability", set.ability), line("nature", "stat_alignment", set.nature), ...set.moves.map((move) => line("move", "move", move))].filter(Boolean);
    if (set.spread) lines.push(element("div", "champ-note", `Stat points: ${set.spread}`));
    if (set.stats) lines.push(element("div", "champ-note", `Stats: ${set.stats}`));
    if (without.length) lines.push(element("div", "champ-note", `Common moves it goes without: ${without.map((row) => `${row.name} (${row.share}%)`).join(", ")}`));
    const part = section(member.called, lines);
    part.querySelector(".champ-heading").prepend(sprite(member.called));
    return part;
  }

  registerWidget("champions-team", {
    name: "My Pokemon Champions team",
    description: "Your six against the ranked doubles meta: where each stands, what the team is weak to, and who is most often run beside them.",
    accent: "var(--teal)",
    title: "My team",
    size: [4, 8],
    settings: [{ key: "team", label: "Your six", type: "textarea", personal: true, default: "", placeholder: "Sneasler, Rillaboom, Incineroar, ...", hint: "Names separated by commas, or the whole team pasted from a team builder, with items and moves" },
      { key: "read", type: "hidden", default: "" },
      { key: "shown", type: "hidden", default: "" },
    ],
    styles: STYLES,
    render(context) {
      const { body, settings, refresh, load, detail, maximized, ask, save, setTitle } = context;
      let shown = settings.shown;
      const draw = async () => {
        const { ranks } = await standings(load);
        const teams = teamsIn(settings.team);
        const current = teams.find((one) => one.name === shown) ?? teams[0];
        const team = teamOf(current?.text, ranks);
        const wrap = element("div", "champ");
        setTitle(current?.name ? `My team: ${current.name}` : "My team");
        if (teams.length > 1 && maximized) {
          wrap.append(
            choice(teams.map((one) => [one.name, one.name]), current.name, (name) => {
              shown = name;
              save({ shown: name });
              draw().catch(() => {});
            })
          );
        }
        // Clank opens the game and watches while the person goes through
        // their team, then writes what he read into this widget's setting.
        // He opens the game and finds the team himself, which takes minutes,
        // so the person is told what will happen before it starts.
        const watch = () =>
          actionButton("Read my team from the game", () =>
            detail("Read my team from the game", (content, close) => {
              const steps = element("ol", "champ-steps");
              for (const step of [
                "Press Start below. Clank opens Pokemon Champions and finds his way to your team by himself.",
                "Leave the tablet alone while he works. It takes several minutes: he looks at each screen and presses one thing at a time.",
                "He only reads. He does not start battles, spend anything or change your team.",
                "The display comes back when he is done. He fills in your team here and tells you what changed.",
              ]) {
                steps.append(element("li", "", step));
              }
              content.append(
                steps,
                actionButton("Start", () => {
                  close();
                  ask("Read my team from Pokemon Champions yourself and update it on the My team widget. Tell me what changed, and only then anything you would do differently.");
                })
              );
            })
          );
        if (!team.length) {
          if (maximized) wrap.append(watch());
          wrap.prepend(message("No team yet. Tap here, then \"Read my team from the game\". Or hold this tile to edit and list them."));
          return body.replaceChildren(wrap);
        }
        const known = team.filter((member) => !member.missing);
        const rows = element("div");
        rows.append(
          ...team.map((member) =>
            member.missing
              ? listRow({ figure: "?", main: member.name, aside: "not in the ranking" })
              : listRow({ figure: String(member.position), main: named(member.called ?? member.name), aside: movement(member), onTap: () => detail(member.name, pokemonPage(member, context)) })
          )
        );
        wrap.append(rows);
        if (!maximized) return body.replaceChildren(wrap);
        const buttons = element("div", "champ-buttons");
        buttons.append(
          watch(),
          actionButton("Ask Clank to review this team", () =>
            ask(`Review my Pokemon Champions ranked doubles team${current?.name ? ` "${current.name}"` : ""}, on the My team widget. Look at the current doubles ranking, what is climbing and what players run on each of mine, and tell me the one or two changes that would help most.`)
          ),
        );
        wrap.append(buttons);

        const [kinds, sets] = await Promise.all([
          Promise.all(known.map((member) => typesOf(load, member).catch(() => ({ types: [] })))),
          Promise.all(known.map((member) => load("champions_pokemon", { champions_name: member.id }).catch(() => ({ rows: [] })))),
        ]);

        // Types that several of the six take double from, worst first.
        const typed = kinds.filter((kind) => kind.types.length);
        const weak = Object.keys(HITS)
          .map((attack) => ({
            attack,
            hurt: known.filter((member, at) => kinds[at].types.length && damage(attack, kinds[at].types) > 1).map((member) => member.name),
            safe: typed.filter((kind) => damage(attack, kind.types) < 1).length,
          }))
          .filter((type) => type.hurt.length >= 3 || (type.hurt.length === 2 && !type.safe))
          .sort((a, b) => b.hurt.length - a.hurt.length || a.safe - b.safe);
        const types = element("div", "champ-types");
        types.append(...weak.map((type) => listRow({ figure: type.attack, main: type.hurt.join(", "), aside: type.safe ? `${type.safe} resist` : "none resist", clamp: false })));
        wrap.append(section("Types that hit several of them hard", weak.length ? [types] : [element("div", "muted", "No type hits three of them for double.")]));

        // Pokemon the players of these six most often bring, not already here.
        const mine = new Set(known.map((member) => member.name));
        const beside = new Map();
        for (const set of sets) {
          const mates = (set.rows ?? []).filter((row) => row.kind === "teammate");
          for (const mate of mates) if (!mine.has(mate.name)) beside.set(mate.name, (beside.get(mate.name) ?? 0) + 1);
        }
        const often = [...beside].sort((a, b) => b[1] - a[1]).slice(0, 6);
        wrap.append(
          section(
            "Most often run beside them",
            often.map(([name, count]) => {
              const mate = ranks.find((entry) => entry.name === name);
              return listRow({ figure: mate ? String(mate.position) : "", main: named(name), aside: `with ${count} of your ${known.length}`, onTap: mate ? () => detail(name, pokemonPage(mate, context)) : undefined });
            })
          )
        );
        // Each member's own set against what players of it run.
        const written = known.map((member, at) => (member.set ? setSection(member, sets[at].rows ?? []) : null)).filter(Boolean);
        if (written.length) {
          const columns = element("div", "champ-columns");
          columns.append(...written);
          wrap.append(element("div", "champ-heading", "Your sets, and the share of players who choose the same"), columns);
        }
        const read = settings.read ? `Read from the game on ${settings.read}. ` : "";
        wrap.append(element("div", "champ-note", `${read}Weaknesses are by type alone: abilities and items are not counted. ${CREDIT}`));
        body.replaceChildren(wrap);
      };
      refresh(900, draw);
    },
  });
  // ---- In a battle ----
  //
  // The "champions-scout" widget holds who the opponent brought (its
  // `opponent` setting: six names, which Clank fills from a picture of the
  // game's team preview, or a person types) and the battles played (its
  // `battles` setting, newest last, at most BATTLES_KEPT). The record widget
  // and this one read the person's own team from the "champions-team"
  // widget on the same dashboard.

  const BATTLES_KEPT = 200;
  // Scouting only names the opponent's six: who to bring is worked out here,
  // on the display, so that there is one answer and not two.
  const SCOUT_ASK =
    "Scout my Pokemon Champions battle: look at the game on the tablet as it is, without opening, pressing or leaving anything, and fill in the opponent's six with battle_opponent. Do not choose who I should bring: the Battle tab works that out. Reply with their six names and nothing else.";
  const MOST_SPENT = 32;

  // The settings of the first widget of a type on this dashboard, straight
  // from its layout, tabs and all.
  async function settingsOf(type) {
    const layout = await fetch(boardUrl, { cache: "no-store" }).then((reply) => reply.json());
    return layout.widgets?.find((widget) => widget.type === type)?.settings ?? {};
  }

  // The person's team that is on show, each member with its set.
  async function myTeam(ranks) {
    const mine = await settingsOf("champions-team");
    const teams = teamsIn(mine.team);
    const current = teams.find((one) => one.name === mine.shown) ?? teams[0];
    return { name: current?.name ?? "", members: teamOf(current?.text, ranks).filter((member) => !member.missing) };
  }

  // A stat out of a "172 HP / 139 Atk / ... / 167 Spe" line.
  const statIn = (line, stat) => Number(String(line ?? "").match(new RegExp(`(\\d+)\\s*${stat}\\b`))?.[1]) || null;

  // ---- How hard each hits the other ----
  //
  // The damage one Pokemon's move does to another, as the games work it out
  // at level 50, from each one's stats, types, item and ability. It knows
  // the things that decide most matchups (the ones named below) and none of
  // the rest: no stat changes, screens, partners, criticals or luck beyond
  // the usual spread of a hit. Moves come from client/vendor/champions-moves.json.

  // Each nature's favoured and neglected stat, as places in STATS.
  const NATURES = { Adamant: [1, 3], Lonely: [1, 2], Brave: [1, 5], Naughty: [1, 4], Bold: [2, 1], Relaxed: [2, 5], Impish: [2, 3], Lax: [2, 4], Timid: [5, 1], Hasty: [5, 2], Jolly: [5, 3], Naive: [5, 4], Modest: [3, 1], Mild: [3, 2], Quiet: [3, 5], Rash: [3, 4], Calm: [4, 1], Gentle: [4, 2], Sassy: [4, 5], Careful: [4, 3] };
  const STAT_AT = { Attack: 1, Defense: 2, "Sp. Atk": 3, "Sp. Def": 4, Speed: 5 };

  // A Pokemon's six stats: what its form starts from plus the points spent,
  // a tenth more on the stat its nature favours and less on the one it neglects.
  function statsFrom(base, points, up, down) {
    return base.map((value, at) => (at === 0 ? value + (points[at] || 0) : Math.floor((value + (points[at] || 0)) * (at === up ? 1.1 : at === down ? 0.9 : 1))));
  }

  let moveTable = null;
  const movesKnown = () => (moveTable ??= fetch("/client/vendor/champions-moves.json").then((reply) => reply.json()));

  // Items that strengthen one type's moves by a fifth, berries that halve
  // one hit of a type that would do double, abilities that take a type's
  // moves for nothing, abilities that turn Normal moves into another type,
  // and the weather an ability brings.
  const TYPE_ITEMS = { "Mystic Water": "Water", "Miracle Seed": "Grass", Charcoal: "Fire", Magnet: "Electric", "Never-Melt Ice": "Ice", "Black Belt": "Fighting", "Poison Barb": "Poison", "Soft Sand": "Ground", "Sharp Beak": "Flying", "Twisted Spoon": "Psychic", "Silver Powder": "Bug", "Hard Stone": "Rock", "Spell Tag": "Ghost", "Dragon Fang": "Dragon", "Black Glasses": "Dark", "Metal Coat": "Steel", "Fairy Feather": "Fairy", "Silk Scarf": "Normal" };
  const BERRIES = { Occa: "Fire", Passho: "Water", Wacan: "Electric", Rindo: "Grass", Yache: "Ice", Chople: "Fighting", Kebia: "Poison", Shuca: "Ground", Coba: "Flying", Payapa: "Psychic", Tanga: "Bug", Charti: "Rock", Kasib: "Ghost", Haban: "Dragon", Colbur: "Dark", Babiri: "Steel", Roseli: "Fairy" };
  const SOAKS = { Levitate: "Ground", "Earth Eater": "Ground", "Lightning Rod": "Electric", "Volt Absorb": "Electric", "Motor Drive": "Electric", "Water Absorb": "Water", "Storm Drain": "Water", "Dry Skin": "Water", "Flash Fire": "Fire", "Well-Baked Body": "Fire", "Sap Sipper": "Grass" };
  const TURNS = { Aerilate: "Flying", Pixilate: "Fairy", Refrigerate: "Ice", Galvanize: "Electric" };
  const WEATHER = { Drought: "sun", Drizzle: "rain", "Sand Stream": "sand", "Snow Warning": "snow" };
  const TERRAIN = { "Grassy Surge": "Grass", "Psychic Surge": "Psychic", "Electric Surge": "Electric" };
  const UNSHAKEN = ["Clear Body", "White Smoke", "Full Metal Body", "Hyper Cutter", "Inner Focus", "Own Tempo", "Oblivious", "Scrappy", "Guard Dog"];

  // What one move does to a Pokemon: the least and most of its HP it takes,
  // in hundredths, or null for a move that does no damage.
  function strike(attacker, defender, name, table) {
    const known = table[plain(name)];
    if (!known || !known[1]) return null;
    let [type, power, kind, spread, , contact, times] = known;
    const weather = WEATHER[attacker.ability] ?? WEATHER[defender.ability];
    let scale = 1;
    if (type === "Normal" && TURNS[attacker.ability]) {
      type = TURNS[attacker.ability];
      scale *= 1.2;
    }
    if (name === "Weather Ball" && weather) {
      type = { sun: "Fire", rain: "Water", sand: "Rock", snow: "Ice" }[weather];
      power = 100;
    }
    if (name === "Knock Off" && defender.item && !/ite( [XYZ])?$/.test(defender.item)) power *= 1.5;
    if (name === "Acrobatics" && !attacker.item) power *= 2;
    if (name === "Expanding Force" && attacker.ability === "Psychic Surge") {
      power *= 1.5;
      spread = 1;
    }
    if (attacker.ability === "Technician" && power <= 60) power *= 1.5;
    if (attacker.ability === "Tough Claws" && contact) scale *= 1.3;
    if (TERRAIN[attacker.ability] === type) scale *= 1.3;
    if (TYPE_ITEMS[attacker.item] === type) scale *= 1.2;
    if (SOAKS[defender.ability] === type && attacker.ability !== "Mold Breaker") return { low: 0, high: 0, type, note: defender.ability };

    const physical = kind === "P";
    let attack = name === "Body Press" ? attacker.stats[2] : name === "Foul Play" ? defender.stats[1] : attacker.stats[physical ? 1 : 3];
    let defence = defender.stats[physical || ["Psyshock", "Psystrike", "Secret Sword"].includes(name) ? 2 : 4];
    if (physical && ["Huge Power", "Pure Power"].includes(attacker.ability)) attack *= 2;
    if (physical && attacker.item === "Choice Band") attack *= 1.5;
    if (!physical && attacker.item === "Choice Specs") attack *= 1.5;
    // Intimidate lowers a physical attacker one step, unless it shrugs it
    // off; Defiant answers it by going up two.
    if (physical && defender.ability === "Intimidate" && !UNSHAKEN.includes(attacker.ability)) attack *= attacker.ability === "Defiant" ? 1.5 : 2 / 3;
    if (!physical && defender.item === "Assault Vest") defence *= 1.5;
    if (!physical && weather === "sand" && defender.types.includes("Rock")) defence *= 1.5;
    if (physical && weather === "snow" && defender.types.includes("Ice")) defence *= 1.5;

    const works = damage(type, defender.types);
    if (weather === "sun") scale *= type === "Fire" ? 1.5 : type === "Water" ? 0.5 : 1;
    if (weather === "rain") scale *= type === "Water" ? 1.5 : type === "Fire" ? 0.5 : 1;
    if (attacker.types.includes(type)) scale *= attacker.ability === "Adaptability" ? 2 : 1.5;
    if (spread) scale *= 0.75;
    if (attacker.item === "Life Orb") scale *= 1.3;
    const berry = BERRIES[String(defender.item).replace(/ Berry$/, "")];
    const halved = berry === type && works > 1;
    const dealt = (Math.floor((22 * power * attack) / defence / 50) + 2) * scale * works * (halved ? 0.5 : 1) * (times || 1);
    const share = (value) => Math.round((value / defender.stats[0]) * 100);
    const sash = defender.item === "Focus Sash" && dealt >= defender.stats[0];
    return { low: share(dealt * 0.85), high: share(dealt), type, spread, note: sash ? "Focus Sash" : halved ? defender.item : "" };
  }

  const quickness = (one) => one.stats[5] * (one.item === "Choice Scarf" ? 1.5 : 1);

  // One of the person's Pokemon against one of the opponent's: each one's
  // hardest move into the other, who moves first, and who comes out ahead.
  function duel(mine, theirs, table, mode = "normal") {
    const best = (attacker, defender) =>
      attacker.moves
        .map((move) => ({ ...move, ...strike(attacker, defender, move.name, table) }))
        .filter((move) => move.high !== undefined)
        .sort((a, b) => b.high - a.high);
    const out = best(mine, theirs);
    const back = best(theirs, mine);
    // Who moves first: by speed, a Tailwind doubling one side's; the other
    // way round under Trick Room; and before all that, by the priority of
    // the move each would use.
    const [mineSpeed, theirSpeed] = [quickness(mine) * (mode === "mine-wind" ? 2 : 1), quickness(theirs) * (mode === "their-wind" ? 2 : 1)];
    const early = (move) => table[plain(move?.name ?? "")]?.[4] ?? 0;
    const first = early(out[0]) !== early(back[0]) ? early(out[0]) > early(back[0]) : mode === "room" ? mineSpeed < theirSpeed : mineSpeed > theirSpeed;
    // How many hits it takes, a Focus Sash costing one more.
    const hits = (move) => (move && move.high > 0 ? Math.min(9, Math.ceil(100 / ((move.low + move.high) / 2)) + (move.note === "Focus Sash" ? 1 : 0)) : 9);
    const [give, take] = [hits(out[0]), hits(back[0])];
    const stands = give >= 5 && take >= 5 ? "even" : give < take || (give === take && first) ? "ahead" : give > take || !first ? "behind" : "even";
    return { out, back, first, give, take, stands };
  }

  // One of the person's own Pokemon as it fights: the stats the game showed,
  // or its Mega's when it holds the stone.
  function fighter(member, forms, evolve = true) {
    const set = member.set;
    if (!set?.moves?.length) return null;
    const stone = /ite( [XYZ])?$/.test(set.item ?? "") ? set.item : null;
    const mega = evolve && stone ? forms.find((form) => /^Mega/.test(form.form) && (!/ [XYZ]$/.test(stone) || form.form.endsWith(stone.slice(-1)))) : null;
    const form = mega ?? formOf(forms, member.called ?? member.name);
    const shown = STATS.map((stat) => statIn(set.stats, stat));
    const points = STATS.map((stat) => statIn(set.spread, stat) || 0);
    const [up, down] = NATURES[set.nature] ?? [];
    const stats = mega || shown.some((value) => !value) ? (form?.stats?.length === 6 ? statsFrom(form.stats, points, up, down) : null) : shown;
    if (!stats) return null;
    return { name: member.name, stats, types: String(form?.types ?? "").split("/").filter(Boolean), item: stone && !mega ? "" : (set.item ?? ""), ability: mega ? String(mega.abilities ?? "").split("|")[0] : (set.ability ?? ""), moves: set.moves.map((name) => ({ name })), mega: Boolean(mega) };
  }

  // ---- Choosing four ----

  // How one matchup stands for the person, from 1 (theirs falls first, by a
  // distance) to -1.
  function worth(fight) {
    if (fight.give >= 9 && fight.take >= 9) return 0;
    const gap = Math.max(-2, Math.min(2, fight.take - fight.give));
    return Math.max(-1, Math.min(1, gap / 2 + (fight.first ? 0.25 : -0.25)));
  }

  const carries = (one, ...moves) => Math.max(0, ...one.moves.filter((move) => moves.includes(move.name)).map((move) => move.share ?? 100));

  // What the opponent's six are probably built to do, from the moves and
  // abilities most players give them: each plan with who would carry it out.
  function plansOf(foes) {
    const who = (test) => foes.map((foe) => ({ name: foe.name, share: Math.round(test(foe)) })).filter((one) => one.share >= 30).sort((a, b) => b.share - a.share);
    const by = (...moves) => who((foe) => carries(foe, ...moves));
    const having = (...abilities) => who((foe) => (abilities.includes(foe.ability) ? 100 : 0));
    const weather = foes.find((foe) => WEATHER[foe.ability]);
    return [
      ["Trick Room", by("Trick Room")],
      ["Tailwind", by("Tailwind")],
      ["Fake Out", by("Fake Out")],
      ["Draws your moves away", by("Follow Me", "Rage Powder")],
      ["Slows you down", by("Icy Wind", "Electroweb", "Thunder Wave")],
      ["Stops priority moves", having("Psychic Surge", "Armor Tail", "Queenly Majesty", "Dazzling")],
      ["Intimidate", having("Intimidate")],
      [weather ? `Brings ${{ sun: "sun", rain: "rain", sand: "a sandstorm", snow: "snow" }[WEATHER[weather.ability]]}` : "", weather ? [{ name: weather.name, share: 100 }] : []],
    ].filter(([label, list]) => label && list.length);
  }

  // Every four the person could bring, best first. `own` is their Pokemon,
  // each as it fights with and without its Mega stone working, since one
  // Pokemon may Mega evolve in a battle; `often` is how likely each of the
  // opponent's is to come; `room` is how likely the battle is to be fought
  // under Trick Room; `leans` is what the person's record says of each of
  // theirs and of fours they have brought before.
  function lineups(own, foes, often, table, room, leans) {
    const kept = new Map();
    const stand = (self, at, mode) => {
      const key = `${self.name}|${self.mega}|${at}|${mode}`;
      if (!kept.has(key)) kept.set(key, worth(duel(self, foes[at], table, mode)));
      return kept.get(key);
    };
    const mixed = (self, at) => (1 - room) * stand(self, at, "normal") + room * stand(self, at, "room");
    const team = (fighters) => {
      let total = 0;
      foes.forEach((foe, at) => {
        const each = fighters.map((self) => mixed(self, at)).sort((a, b) => b - a);
        // An answer to each of theirs, a second counting for less, and a
        // charge for one of theirs that most of the four are behind.
        total += often[at] * (0.75 * each[0] + 0.25 * each[1] - (each.filter((value) => value < 0).length >= 3 ? 0.5 : 0));
      });
      if (fighters.some((self) => carries(self, "Fake Out"))) total += 0.3;
      if (fighters.some((self) => carries(self, "Tailwind", "Icy Wind", "Trick Room", "Electroweb"))) total += room > 0.4 && !fighters.some((self) => carries(self, "Trick Room", "Taunt", "Imprison")) ? 0.15 : 0.4;
      return total;
    };
    const fours = [];
    for (let a = 0; a < own.length; a++)
      for (let b = a + 1; b < own.length; b++)
        for (let c = b + 1; c < own.length; c++)
          for (let d = c + 1; d < own.length; d++) {
            const picked = [a, b, c, d];
            const stones = picked.filter((at) => own[at].mega);
            let best = null;
            for (const evolves of stones.length ? stones : [null]) {
              const fighters = picked.map((at) => (at === evolves ? own[at].mega : own[at].plain));
              const score = team(fighters) + picked.reduce((sum, at) => sum + (leans.each[own[at].plain.name] ?? 0) * 0.3, 0) + (leans.four(picked.map((at) => own[at].plain.name)) ?? 0) * 0.6;
              if (!best || score > best.score) best = { picked, fighters, score, evolves: evolves === null ? "" : own[evolves].plain.name };
            }
            fours.push(best);
          }
    fours.sort((x, y) => y.score - x.score);
    for (const four of fours.slice(0, 2)) {
      // The two to lead: between them the best answers to what is likely
      // to come, with a Fake Out or a way to set the pace counting for more.
      let lead = null;
      for (let x = 0; x < 4; x++)
        for (let y = x + 1; y < 4; y++) {
          const pair = [four.fighters[x], four.fighters[y]];
          const score = foes.reduce((sum, foe, at) => sum + often[at] * Math.max(mixed(pair[0], at), mixed(pair[1], at)), 0) + (pair.some((self) => carries(self, "Fake Out")) ? 0.4 : 0) + (pair.some((self) => carries(self, "Tailwind", "Trick Room")) ? 0.4 : 0);
          if (!lead || score > lead.score) lead = { names: pair.map((self) => self.name), score };
        }
      four.lead = lead.names;
      four.answers = four.fighters.map((self) => ({ name: self.name, beats: foes.filter((foe, at) => mixed(self, at) >= 0.5).map((foe) => foe.name) }));
      four.open = foes.filter((foe, at) => Math.max(...four.fighters.map((self) => mixed(self, at))) < 0).map((foe) => foe.name);
    }
    return fours;
  }

  // A page for one matchup: every move each has into the other.
  function duelPage(mine, theirs, fight) {
    return (content) => {
      const lines = (moves, withShare) =>
        moves.map((move) => listRow({ main: `${move.name}${move.spread ? " (both targets)" : ""}`, aside: `${move.low} to ${move.high}%${move.note ? ` · ${move.note}` : ""}${withShare && move.share ? ` · run by ${Math.round(move.share)}%` : ""}`, clamp: false }));
      content.append(
        facts([
          ["Moves first", fight.first ? mine.name : theirs.name],
          ["Speeds", `${mine.stats[5]} against ${theirs.stats[5]}`],
          [`${mine.name} needs`, fight.give >= 9 ? "too many hits" : `${fight.give} ${fight.give === 1 ? "hit" : "hits"}`],
          [`${theirs.name} needs`, fight.take >= 9 ? "too many hits" : `${fight.take} ${fight.take === 1 ? "hit" : "hits"}`],
        ]),
        section(`${mine.name} into ${theirs.name}`, lines(fight.out, false)),
        section(`${theirs.name} into ${mine.name}`, lines(fight.back, true)),
        element(
          "div",
          "champ-note",
          `${theirs.name} is taken as most players run it: ${[theirs.item || "no item counted", theirs.ability, theirs.mega].filter(Boolean).join(", ")}, with stats ${theirs.stats.join(" / ")}. Each figure is the share of the other's HP one use takes. Not counted: stat changes, screens, partners, critical hits, Tailwind and Trick Room. Move data is the main games', so a move Pokemon Champions has changed will be off.`
        )
      );
    };
  }

  // What an opponent's Pokemon most likely is: the form it takes (a Mega,
  // when nearly everyone gives it the stone), and how fast it usually is
  // and can be. A stat is its base at this level plus the points spent on
  // it, a tenth more or less with a nature that favours or neglects it.
  function likely(entry, record, rows) {
    const of = (kind) => rows.filter((row) => row.kind === kind);
    const item = of("held_item")[0];
    const stone = item && /ite( [XYZ])?$/.test(item.name) && item.share >= 50 ? item.name : null;
    const forms = record.forms ?? [];
    const mega = stone && forms.find((form) => /^Mega/.test(form.form) && (!/ [XYZ]$/.test(stone) || form.form.endsWith(stone.slice(-1))));
    const form = mega ?? formOf(forms, entry.name);
    const base = form?.stats?.[5] ?? null;
    const nature = of("stat_alignment")[0];
    const spread = of("stat_points")[0];
    const lean = nature?.up === "Speed" ? 1.1 : nature?.down === "Speed" ? 0.9 : 1;
    const points = (spread?.points ?? []).map((value) => Number(value) || 0);
    return {
      name: entry.name,
      stats: form?.stats?.length === 6 ? statsFrom(form.stats, points, STAT_AT[nature?.up], STAT_AT[nature?.down]) : null,
      item: item && item.share >= 40 ? item.name : "",
      ability: mega ? String(mega.abilities ?? "").split("|")[0] : (of("ability")[0]?.name ?? ""),
      moves: of("move").filter((row) => row.share >= 15).map((row) => ({ name: row.name, share: row.share })),
      types: form ? String(form.types).split("/") : [],
      mega: mega ? `Mega ${Math.round(item.share)}%` : "",
      usual: base ? Math.floor((base + (Number(spread?.points?.[5]) || 0)) * lean) : null,
      fastest: base ? Math.floor((base + MOST_SPENT) * 1.1) : null,
      scarf: of("held_item").find((row) => row.name === "Choice Scarf")?.share ?? 0,
    };
  }

  // The opponent's Pokemon in a recorded battle: the ones that came out, where
  // that was marked, and otherwise all six.
  const sidesOf = (battle) => (battle.faced?.length ? battle.faced : (battle.opponent ?? []));
  const record = (battles) => `${battles.filter((battle) => battle.result === "won").length}-${battles.filter((battle) => battle.result === "lost").length}`;
  const listed = (text) => String(text ?? "").split(/[,\n]/).map((name) => name.trim()).filter(Boolean);

  // One of the opponent's Pokemon: what it is, what it probably carries, how
  // its speed stands against the person's own, and how battles against it
  // have gone.
  function scoutCard(entry, kind, rows, mine, battles, open) {
    const card = element("button", "champ-card");
    card.type = "button";
    card.addEventListener("click", open);
    const top = element("div", "champ-card-top");
    const words = element("div", "grow");
    words.append(element("div", "champ-card-name", entry.name), element("div", "champ-note", [kind.types.join(" / "), entry.position ? `rank ${entry.position}` : "", kind.mega].filter(Boolean).join(" · ")));
    top.append(sprite(entry.name, "champ-card-sprite"), words);
    card.append(top);
    const of = (wanted, count) => rows.filter((row) => row.kind === wanted).slice(0, count);
    const line = (label, values) => {
      if (!values.length) return;
      const row = element("div", "champ-card-line");
      row.append(element("span", "champ-card-label", label), element("span", "", values.map((row) => (row.share ? `${row.name} ${Math.round(row.share)}%` : row.name)).join(", ")));
      card.append(row);
    };
    line("Item", of("held_item", 2));
    line("Ability", of("ability", 2).filter((row, at) => at === 0 || row.share >= 20));
    line("Moves", of("move", 5));
    if (kind.usual) {
      const faster = mine.filter((member) => statIn(member.set?.stats, "Spe") > kind.usual).map((member) => member.name);
      const speed = element("div", "champ-card-line");
      const scarf = kind.scarf >= 10 ? `, Choice Scarf ${Math.round(kind.scarf)}%` : "";
      speed.append(element("span", "champ-card-label", "Speed"), element("span", "", `usually ${kind.usual}, at most ${kind.fastest}${scarf}. ${faster.length ? `Yours that are faster: ${faster.join(", ")}` : mine.some((member) => member.set?.stats) ? "None of yours is faster" : ""}`));
      card.append(speed);
    }
    if (kind.types.length) {
      const weak = Object.keys(HITS).filter((attack) => damage(attack, kind.types) > 1).map((attack) => (damage(attack, kind.types) > 2 ? `${attack} x4` : attack));
      const row = element("div", "champ-card-line");
      row.append(element("span", "champ-card-label", "Weak to"), element("span", "", weak.join(", ") || "nothing"));
      card.append(row);
    }
    const met = battles.filter((battle) => sidesOf(battle).includes(entry.name));
    if (met.length) card.append(element("div", "champ-note", `You are ${record(met)} against teams with it.`));
    return card;
  }

  registerWidget("champions-scout", {
    name: "Pokemon Champions battle",
    description: "For the battle you are in: what each of the opponent's six most likely carries, how fast it is beside yours and what it is weak to. Clank fills it in from the game's team preview.",
    accent: "var(--peach)",
    title: "This battle",
    size: [12, 8],
    settings: [
      { key: "opponent", label: "Opponent's six", type: "textarea", personal: true, default: "", placeholder: "Sneasler, Rillaboom, ...", hint: "Clank fills this in when asked to scout; names separated by commas" },
      { key: "plan", type: "hidden", default: "" },
      { key: "battles", type: "hidden", default: [] },
    ],
    styles: `
      .champ-cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: 0.5rem; }
      .champ-card { display: block; padding: 0.45rem 0.6rem; border: 1px solid var(--line); border-radius: 0.8rem; background: var(--bg); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
      .champ-card-top { display: flex; align-items: center; gap: 0.5rem; margin-bottom: 0.15rem; }
      .champ-card-sprite { flex: none; width: 2.2rem; height: 2.2rem; object-fit: contain; }
      .champ-card-name { font-size: 0.95rem; font-weight: 600; }
      .champ-card-line { display: flex; gap: 0.4rem; padding: 0.06rem 0; font-size: 0.74rem; line-height: 1.3; }
      .champ-card-label { flex: none; width: 3rem; color: var(--muted); }
      .champ-plan { margin-bottom: 0.3rem; padding: 0.4rem 0.6rem; border-left: 3px solid var(--accent); font-size: 0.9rem; line-height: 1.4; }
      .champ-bring { display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: 0.4rem 1rem; }
      .champ-pick { padding: 0.3rem 0.5rem; border-left: 3px solid var(--accent); font-size: 0.9rem; }
      .champ-pick .champ-new { margin-left: auto; font-size: 0.75rem; }
      .champ-rest { border-left-color: var(--line); opacity: 0.6; }
      .champ-answer { display: flex; align-items: center; gap: 0.9rem; padding: 0.35rem 0; }
      .champ-answer-label { flex: none; width: 5.2rem; color: var(--accent); font-size: 0.85rem; font-weight: 600; }
      .champ-answer .champ-four { font-size: 1.25rem; gap: 0.3rem 1.3rem; }
      .champ-answer .champ-sprite { width: 2.6rem; height: 2.6rem; }
      .champ-after > .champ-answer-label { width: auto; }
      .champ-more { margin-top: 0.4rem; border-top: 1px solid var(--line); padding-top: 0.5rem; }
      .champ-more summary { color: var(--muted); font-size: 0.85rem; cursor: pointer; padding: 0.3rem 0; }
      .champ-more[open] summary { margin-bottom: 0.4rem; }
      .champ-plans { display: flex; flex-wrap: wrap; gap: 0.35rem; }
      .champ-plan-chip { padding: 0.2rem 0.6rem; border: 1px solid var(--line); border-radius: 2rem; font-size: 0.78rem; }
      .champ-warn { border-color: var(--red); color: var(--red); font-weight: 600; }
      .champ-bring-line { display: flex; align-items: center; gap: 0.7rem; padding: 0.15rem 0; }
      .champ-bring-line .champ-new { flex: none; width: 2.8rem; font-size: 0.8rem; }
      .champ-four { display: flex; flex-wrap: wrap; gap: 0.2rem 1rem; font-size: 0.95rem; font-weight: 600; }
      .champ-order { font-size: 0.82rem; margin: 0.2rem 0; }
      .champ-turn { width: 100%; border-collapse: separate; border-spacing: 0.2rem; font-size: 0.76rem; }
      .champ-turn th { font-weight: 500; text-align: left; }
      .champ-turn td { padding: 0.25rem 0.4rem; border-radius: 0.4rem; background: var(--bg); text-align: center; white-space: nowrap; }
      .champ-turn td.champ-ahead { background: color-mix(in srgb, var(--green) 30%, var(--bg)); font-weight: 600; }
      .champ-turn td.champ-behind { background: color-mix(in srgb, var(--red) 30%, var(--bg)); font-weight: 600; }
      .champ-turn td.champ-half { background: color-mix(in srgb, var(--yellow) 18%, var(--bg)); }
      .champ-grid { width: 100%; border-collapse: separate; border-spacing: 0.25rem; table-layout: fixed; font-size: 0.72rem; }
      .champ-grid th { font-weight: 600; text-align: center; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .champ-grid th .champ-sprite { display: block; margin: 0 auto; }
      .champ-grid .champ-grid-mine { width: 6.5rem; text-align: left; }
      .champ-grid .champ-grid-mine .champ-sprite { display: inline-block; margin: -0.3rem 0.2rem -0.3rem 0; vertical-align: middle; }
      .champ-grid td { border-radius: 0.5rem; background: var(--bg); }
      .champ-grid td.champ-ahead { background: color-mix(in srgb, var(--green) 28%, var(--bg)); }
      .champ-grid td.champ-behind { background: color-mix(in srgb, var(--red) 28%, var(--bg)); }
      .champ-cell { display: flex; flex-direction: column; align-items: center; width: 100%; padding: 0.25rem 0.1rem; border: 0; background: none; color: var(--text); font: inherit; line-height: 1.25; cursor: pointer; }
      .champ-cell .champ-note { font-size: 0.65rem; }
      .champ-after { display: flex; flex-direction: column; gap: 0.4rem; }
      .champ-marks { display: flex; flex-wrap: wrap; align-items: center; gap: 0.4rem; font-size: 0.8rem; }
      .champ-mark { display: inline-flex; align-items: center; gap: 0.3rem; padding: 0.25rem 0.6rem 0.25rem 0.3rem; border: 1px solid var(--line); border-radius: 2rem; background: var(--bg); color: var(--text); font: inherit; cursor: pointer; }
      .champ-mark .champ-sprite { width: 1.5rem; height: 1.5rem; margin: 0; }
      .champ-mark[aria-pressed="true"] { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 25%, var(--bg)); }
      @media (max-width: 700px) { .champ-card-line { font-size: 0.85rem; } .champ-card-label { width: 3.6rem; } }
    `,
    render(context) {
      const { body, settings, refresh, load, detail, ask, save, toast } = context;
      // What a person has tapped during this battle: who is on the field
      // now, who has come out on each side, and the speed the grid assumes.
      const field = { mine: new Set(), theirs: new Set() };
      const brought = new Set();
      const faced = new Set();
      let mode = null;
      let state = null;
      let moreOpen = false;

      // A battle that has ended: kept with who was faced and who was
      // brought on each side, and the tab cleared for the next one.
      const ended = (result) => () => {
        const battle = { at: new Date().toISOString(), result, team: state.mine.name, opponent: listed(settings.opponent).slice(0, 6), brought: [...brought], faced: [...faced] };
        save({ battles: [...(Array.isArray(settings.battles) ? settings.battles : []), battle].slice(-BATTLES_KEPT), opponent: "", plan: "" });
        toast(result === "won" ? "Win recorded" : "Loss recorded");
      };

      // A row of Pokemon to mark by tapping. `most` keeps a row to that many,
      // dropping the one marked longest ago.
      const marks = (title, names, chosen, changed, most = 6) => {
        const row = element("div", "champ-marks");
        row.append(element("span", "champ-card-label", title));
        for (const name of names) {
          const button = actionButton("", () => {
            if (chosen.has(name)) chosen.delete(name);
            else {
              chosen.add(name);
              if (chosen.size > most) chosen.delete(chosen.values().next().value);
            }
            changed(name);
          }, "champ-mark");
          button.append(sprite(name), element("span", "", name));
          button.setAttribute("aria-pressed", String(chosen.has(name)));
          row.append(button);
        }
        return row;
      };

      const named4 = (names) => {
        const row = element("span", "champ-four");
        row.append(...names.map((name) => named(name)));
        return row;
      };

      // The two on each side that are out now: what every move does to
      // each target, and the order the four move in.
      const fieldView = () => {
        const { own, foes, table, fours } = state;
        const mine = own.map((one, at) => fours[0]?.fighters[fours[0].picked.indexOf(at)] ?? one.mega ?? one.plain).filter((self) => field.mine.has(self.name));
        const theirs = foes.filter((foe) => field.theirs.has(foe.name));
        const part = element("div", "champ-field");
        if (!mine.length || !theirs.length) {
          part.append(element("div", "champ-note", "Tap up to two of yours and two of theirs to see what each move does this turn."));
          return part;
        }
        const pace = (one, side) => quickness(one) * ((mode === "mine-wind" && side === "mine") || (mode === "their-wind" && side === "theirs") ? 2 : 1);
        const order = [...mine.map((one) => [one, "mine"]), ...theirs.map((one) => [one, "theirs"])].sort((a, b) => (pace(b[0], b[1]) - pace(a[0], a[1])) * (mode === "room" ? -1 : 1));
        part.append(element("div", "champ-order", `Moves in this order: ${order.map(([one, side]) => `${one.name} (${Math.round(pace(one, side))})`).join(", ")}`));
        const block = (attackers, targets, withShare) => {
          const table2 = element("table", "champ-turn");
          const head = element("tr");
          head.append(element("th"), ...targets.map((target) => element("th", "", `into ${target.name}`)));
          table2.append(head);
          for (const attacker of attackers) {
            for (const move of attacker.moves) {
              const hits = targets.map((target) => strike(attacker, target, move.name, table));
              if (hits.every((hit) => !hit)) continue;
              const row = element("tr");
              const early = table[plain(move.name)]?.[4] > 0 ? ", goes first" : "";
              row.append(element("th", "", `${attacker.name}: ${move.name}${withShare && move.share ? ` (${Math.round(move.share)}%${early})` : early ? ` (${early.slice(2)})` : ""}`));
              for (const hit of hits) {
                const cell = element("td", hit && hit.low >= 100 ? (withShare ? "champ-behind" : "champ-ahead") : hit && hit.high >= 50 ? "champ-half" : "");
                cell.textContent = hit ? `${hit.low} to ${hit.high}%${hit.note ? ` · ${hit.note}` : ""}` : "";
                row.append(cell);
              }
              table2.append(row);
            }
          }
          return table2;
        };
        part.append(section("Your moves", [block(mine, theirs, false)]), section("What they probably have", [block(theirs, mine, true)]));
        return part;
      };

      // One battle is taken a step at a time: who to bring, then who came
      // out first and what to do about it, then how it went. Which step, and
      // what has been tapped, is kept on this device for the battle in hand,
      // so that closing the panel over the game loses nothing.
      const KEPT = "clank-champions-battle";
      let step = "bring";
      const keep = () => {
        try {
          localStorage.setItem(KEPT, JSON.stringify({ against: state.names.join(), step, mode, mine: [...field.mine], theirs: [...field.theirs], brought: [...brought], faced: [...faced] }));
        } catch {
          // Nowhere to keep it: the taps last as long as the page does.
        }
      };
      const recall = (names) => {
        let kept = null;
        try {
          kept = JSON.parse(localStorage.getItem(KEPT) ?? "null");
        } catch {
          kept = null;
        }
        for (const set of [field.mine, field.theirs, brought, faced]) set.clear();
        if (kept?.against !== names.join()) return false;
        step = kept.step ?? "bring";
        mode = kept.mode ?? null;
        for (const [set, list] of [[field.mine, kept.mine], [field.theirs, kept.theirs], [brought, kept.brought], [faced, kept.faced]]) for (const name of list ?? []) set.add(name);
        return true;
      };
      const go = (next) => {
        step = next;
        keep();
        draw();
      };

      // The opening turn put to Clank in figures, so that what he advises is
      // worked out from the same numbers the tab shows.
      const opening = () => {
        const { own, foes, table, fours, plans } = state;
        const mine = own.map((one, at) => fours[0]?.fighters[fours[0].picked.indexOf(at)] ?? one.mega ?? one.plain).filter((self) => field.mine.has(self.name));
        const theirs = foes.filter((foe) => field.theirs.has(foe.name));
        const said = (attackers, targets, likely) =>
          attackers
            .map((attacker) => {
              const moves = attacker.moves.slice(0, likely ? 5 : 4).map((move) => {
                const hits = targets.map((target) => strike(attacker, target, move.name, table)).map((hit, at) => (hit ? `${targets[at].name} ${hit.low}-${hit.high}%` : ""));
                const early = table[plain(move.name)]?.[4] > 0 ? " (priority)" : "";
                return `${move.name}${likely && move.share ? ` ${Math.round(move.share)}%` : ""}${early}${hits.some(Boolean) ? `: ${hits.filter(Boolean).join(", ")}` : ""}`;
              });
              return `${attacker.name} [speed ${Math.round(quickness(attacker))}${attacker.item ? `, ${attacker.item}` : ""}${attacker.ability ? `, ${attacker.ability}` : ""}] ${moves.join("; ")}`;
            })
            .join(" | ");
        const built = plans.map(([label, who]) => `${label} (${who.map((one) => one.name).join(", ")})`).join("; ");
        return [
          "Opening turn of my Pokemon Champions doubles battle. Answer from these figures alone, using no tools, in three short sentences: what each of my two should do this turn and why. Damage is the share of the target's HP.",
          `Mine: ${said(mine, theirs, false)}.`,
          `Theirs, as most players run them, with how many run each move: ${said(theirs, mine, true)}.`,
          built ? `Their six are built for: ${built}.` : "",
          `In the back for me: ${(fours[0]?.picked ?? []).map((at) => own[at].plain.name).filter((name) => !field.mine.has(name)).join(", ") || "unknown"}.`,
        ].filter(Boolean).join(" ").slice(0, 1900);
      };

      const draw = () => {
        const { mine, battles, names, theirs, own, foes, table, plans, room, fours, leans } = state;
        const wrap = element("div", "champ");
        if (!names.length) {
          const buttons = element("div", "champ-buttons");
          buttons.append(actionButton("Scout the battle on the tablet", () => ask(SCOUT_ASK)));
          wrap.append(buttons, message(`No opponent yet. When the matchup is made, press the button above or say "Hey Clank, scout this battle". Your record is ${record(battles)}.`));
          return body.replaceChildren(wrap);
        }
        const best = fours[0];
        const steps = choice([["bring", "1. Bring"], ["leads", "2. First turn"], ["result", "3. Result"]], step, go);
        wrap.append(steps);

        if (step === "bring") {
          if (best) {
            const bring = element("div", "champ-answer");
            bring.append(element("div", "champ-answer-label", "Bring"), named4(best.picked.map((at) => own[at].plain.name)));
            const lead = element("div", "champ-answer");
            lead.append(element("div", "champ-answer-label", "Lead with"), named4(best.lead));
            wrap.append(bring, lead);
            const notes = [];
            if (best.evolves) notes.push(`Mega evolve ${best.evolves}`);
            const setter = plans.find(([label]) => label === "Trick Room");
            if (setter && room >= 0.3) notes.push(`expect Trick Room from ${setter[1].map((one) => one.name).join(" or ")}`);
            if (best.open.length) notes.push(`nothing here is ahead of ${best.open.join(" or ")}`);
            const said = leans.four(best.picked.map((at) => own[at].plain.name), true);
            if (said) notes.push(`you are ${said} with this four against these`);
            if (notes.length) wrap.append(element("div", "champ-note", `${notes.join(" · ")}.`));
          } else {
            wrap.append(element("div", "champ-note", "Your team's moves and stats are not on the My team widget, so nothing can be worked out. Read your team from the game first."));
          }
          const next = element("div", "champ-buttons");
          next.append(actionButton("The battle has started", () => {
            // The two advised to lead are taken as the two that did, until
            // a tap says otherwise.
            if (!field.mine.size) for (const name of best?.lead ?? []) field.mine.add(name);
            go("leads");
          }));
          wrap.append(next);
        }

        if (step === "leads") {
          const pick = element("div", "champ-after");
          pick.append(
            element("div", "champ-answer-label", "Who came out first?"),
            marks("Yours", own.map((one) => one.plain.name), field.mine, () => { keep(); draw(); }, 2),
            marks("Theirs", foes.map((foe) => foe.name), field.theirs, () => { keep(); draw(); }, 2)
          );
          const ready = field.mine.size && field.theirs.size;
          const buttons = element("div", "champ-buttons");
          const advise = actionButton("What should I do first?", () => {
            ask(opening());
            // What came out was brought, and a four advised is taken as the
            // four brought until a tap says otherwise.
            for (const at of best?.picked ?? []) brought.add(own[at].plain.name);
            for (const name of field.mine) brought.add(name);
            for (const name of field.theirs) faced.add(name);
            go("result");
          });
          advise.disabled = !ready;
          buttons.append(advise);
          wrap.append(pick, buttons, element("div", "champ-note", ready ? "Clank answers in the line at the top; then this moves on to the result." : "Tap the two of yours and the two of theirs that are out."));
        }

        if (step === "result") {
          if (!brought.size) for (const at of best?.picked ?? []) brought.add(own[at].plain.name);
          const after = element("div", "champ-after");
          const results = element("div", "champ-buttons");
          results.append(actionButton("I won", ended("won")), actionButton("I lost", ended("lost")));
          after.append(
            element("div", "champ-answer-label", "When it is over"),
            marks("You brought", mine.members.map((member) => member.name), brought, () => { keep(); draw(); }),
            marks("They brought", theirs.map((one) => one.entry.name), faced, () => { keep(); draw(); }),
            results
          );
          wrap.append(after);
        }

        // Everything behind the answer, for when there is time to look.
        const more = element("details", "champ-more");
        more.open = moreOpen;
        more.addEventListener("toggle", () => (moreOpen = more.open));
        more.append(element("summary", "", "The working behind this"));
        if (plans.length) {
          const row = element("div", "champ-plans");
          row.append(...plans.map(([label, who]) => element("span", label === "Trick Room" ? "champ-plan-chip champ-warn" : "champ-plan-chip", `${label}: ${who.map((one) => (one.share < 100 ? `${one.name} ${one.share}%` : one.name)).join(", ")}`)));
          more.append(section("What their team is probably built to do", [row]));
        }
        if (best && fours[1]) {
          const out = best.picked.filter((at) => !fours[1].picked.includes(at)).map((at) => own[at].plain.name);
          const into = fours[1].picked.filter((at) => !best.picked.includes(at)).map((at) => own[at].plain.name);
          const why = best.answers.filter((one) => one.beats.length).map((one) => `${one.name} for ${one.beats.join(", ")}`);
          more.append(section("Why this four", [element("div", "champ-note", `${why.join(" · ") || "No clear answers"}. Next best: ${into.join(" and ")} in place of ${out.join(" and ")}.${room >= 0.3 ? ` Weighed ${Math.round(room * 100)}% for Trick Room going up.` : ""}`)]));
        }
        if (own.length && foes.length) {
          const speeds = [["normal", "As they stand"], ["room", "Under Trick Room"], ["their-wind", "Their Tailwind"], ["mine-wind", "Your Tailwind"]];
          more.append(section("Who moves first", [choice(speeds, mode, (value) => { mode = value; keep(); draw(); })]));
          if (field.mine.size && field.theirs.size) more.append(section("On the field: what each move does", [fieldView()]));
          const grid = element("table", "champ-grid");
          const head = element("tr");
          head.append(element("th"), ...foes.map((foe) => {
            const cell = element("th");
            cell.append(sprite(foe.name), element("div", "", foe.name));
            return cell;
          }));
          grid.append(head);
          for (const [at, one] of own.entries()) {
            // As it would fight in the four chosen, where it is one of them.
            const self = best?.fighters[best.picked.indexOf(at)] ?? one.mega ?? one.plain;
            const row = element("tr");
            const who = element("th", "champ-grid-mine");
            who.append(sprite(self.name), element("span", "", self.name));
            row.append(who);
            for (const foe of foes) {
              const fight = duel(self, foe, table, mode);
              const cell = element("td", `champ-${fight.stands}`);
              const button = actionButton("", () => detail(`${self.name} against ${foe.name}`, duelPage(self, foe, fight)), "champ-cell");
              button.append(element("span", "", `gives ${fight.out[0]?.high ?? 0}%`), element("span", "", `takes ${fight.back[0]?.high ?? 0}%`), element("span", "champ-note", fight.first ? "first" : "second"));
              cell.append(button);
              row.append(cell);
            }
            grid.append(row);
          }
          more.append(section("Every matchup: the most one hit gives and takes", [grid]));
        }
        const cards = element("div", "champ-cards");
        cards.append(...theirs.map((one) => scoutCard(one.entry, one.kind, one.rows, mine.members, battles, () => detail(one.entry.name, pokemonPage(one.entry, context)))));
        const again = element("div", "champ-buttons");
        again.append(actionButton("Scout again", () => ask(SCOUT_ASK)), actionButton("Clear this battle", () => save({ opponent: "", plan: "" })));
        more.append(
          section("What each of theirs usually runs", [cards]),
          again,
          element("div", "champ-note", `Their side is what players of each most often run in ranked doubles, not what this opponent has. The four is chosen for an answer to each of theirs, pace and Fake Out, one Mega, and your own record; it does not know stat changes, screens or what a partner does. ${CREDIT}`)
        );
        wrap.append(more);
        const scrolled = body.firstElementChild?.scrollTop ?? 0;
        body.replaceChildren(wrap);
        wrap.scrollTop = scrolled;
      };

      refresh(900, async () => {
        const { ranks } = await standings(load);
        const mine = await myTeam(ranks).catch(() => ({ name: "", members: [] }));
        const battles = Array.isArray(settings.battles) ? settings.battles : [];
        const names = listed(settings.opponent).slice(0, 6);
        const theirs = (
          await Promise.all(
            names.map(async (name) => {
              const entry = ranks.find((other) => other.id === plain(name) || plain(other.name) === plain(name)) ?? ranks.find((other) => plain(other.name) === plain(name.split("-")[0]));
              if (!entry) return null;
              const [forms, sets] = await Promise.all([load("champions_forms", { champions_name: entry.id }).catch(() => ({ forms: [] })), load("champions_pokemon", { champions_name: entry.id }).catch(() => ({ rows: [] }))]);
              const rows = sets.rows ?? [];
              return { entry, rows, kind: likely(entry, forms, rows) };
            })
          )
        ).filter(Boolean);
        const [table, records] = names.length ? await Promise.all([movesKnown(), Promise.all(mine.members.map((member) => load("champions_forms", { champions_name: member.id }).catch(() => ({ forms: [] }))))]) : [{}, []];
        const foes = theirs.map((one) => one.kind).filter((kind) => kind.stats);
        // Each of the person's as it fights without its Mega stone working,
        // and with, where it holds one.
        const own = mine.members
          .map((member, at) => {
            const forms = records[at]?.forms ?? [];
            const [plainly, evolved] = [fighter(member, forms, false), fighter(member, forms, true)];
            return plainly && { plain: plainly, mega: evolved?.mega ? evolved : null };
          })
          .filter(Boolean);

        // How likely each of theirs is to come: four of six, moved by how
        // often it has when the person met it, and up for a likely Mega.
        const often = foes.map((foe) => {
          const met = battles.filter((battle) => battle.faced?.length && (battle.opponent ?? []).includes(foe.name));
          const came = met.filter((battle) => battle.faced.includes(foe.name)).length;
          return Math.max((came + 2) / (met.length + 3), foe.mega ? 0.85 : 0);
        });
        const plans = plansOf(foes);
        const room = Math.min(0.75, ((plans.find(([label]) => label === "Trick Room")?.[1][0]?.share ?? 0) / 100) * 0.8);
        // What the person's record says: of each of theirs when brought
        // against any of these six, and of a four brought before. A few
        // battles say little, so each is pulled towards nothing.
        const against = battles.filter((battle) => sidesOf(battle).some((name) => names.includes(name)));
        const pull = (list) => (list.length ? (2 * list.filter((battle) => battle.result === "won").length - list.length) / (list.length + 3) : 0);
        const leans = {
          each: Object.fromEntries(own.map((one) => [one.plain.name, pull(against.filter((battle) => (battle.brought ?? []).includes(one.plain.name)))])),
          four: (four, words) => {
            const same = against.filter((battle) => (battle.brought ?? []).length === 4 && four.every((name) => battle.brought.includes(name)));
            return words ? (same.length ? record(same) : "") : pull(same);
          },
        };
        const fours = own.length >= 4 && foes.length ? lineups(own, foes, often, table, room, leans) : [];
        // A new opponent starts at the first step; the same one takes up
        // where the taps left off, on this page or a fresh one.
        if (!state || state.names.join() !== names.join()) {
          step = "bring";
          mode = null;
          recall(names);
        }
        mode ??= room >= 0.5 ? "room" : "normal";
        state = { mine, battles, names, theirs, own, foes, table, plans, room, fours, leans };
        draw();
      });
    },
  });

  registerWidget("champions-record", {
    name: "Pokemon Champions record",
    description: "Wins and losses recorded on the battle widget: the run of results, and the Pokemon you lose to most.",
    accent: "var(--green)",
    title: "My record",
    size: [4, 8],
    settings: [{ key: "count", label: "Battles listed", type: "number", default: 8 }],
    styles: "",
    render({ body, settings, refresh, maximized }) {
      refresh(60, async () => {
        const scout = await settingsOf("champions-scout");
        const battles = Array.isArray(scout.battles) ? scout.battles : [];
        const wrap = element("div", "champ");
        if (!battles.length) {
          wrap.append(message("No battles recorded yet. After one, press \"I won\" or \"I lost\" on the battle tab."));
          return body.replaceChildren(wrap);
        }
        const won = battles.filter((battle) => battle.result === "won").length;
        wrap.append(facts([["Record", record(battles)], ["Won", `${Math.round((won / battles.length) * 100)}%`], ["Last ten", record(battles.slice(-10))]]));
        // Pokemon met at least twice, the ones lost to most often first.
        const met = new Map();
        for (const battle of battles) for (const name of sidesOf(battle)) met.set(name, [...(met.get(name) ?? []), battle]);
        const hard = [...met]
          .filter(([, faced]) => faced.length >= 2)
          .map(([name, faced]) => ({ name, faced, lost: faced.filter((battle) => battle.result === "lost").length / faced.length }))
          .sort((a, b) => b.lost - a.lost || b.faced.length - a.faced.length)
          .slice(0, maximized ? 12 : 4);
        if (hard.length) wrap.append(section("Hardest to beat", hard.map((one) => listRow({ main: named(one.name), aside: `${record(one.faced)} in ${one.faced.length}` }))));
        // The person's own Pokemon by how battles they were brought to went,
        // and each one's worst pairing with something on the other side.
        const used = new Map();
        for (const battle of battles) for (const name of battle.brought ?? []) used.set(name, [...(used.get(name) ?? []), battle]);
        const own = [...used].map(([name, with_]) => ({ name, with_, won: with_.filter((battle) => battle.result === "won").length / with_.length })).sort((a, b) => b.won - a.won || b.with_.length - a.with_.length);
        if (own.length) {
          wrap.append(
            section(
              "Your Pokemon, when brought",
              own.slice(0, maximized ? 18 : 6).map((one) => {
                const against = new Map();
                for (const battle of one.with_) for (const name of sidesOf(battle)) against.set(name, [...(against.get(name) ?? []), battle]);
                const worst = [...against].filter(([, faced]) => faced.length >= 2).map(([name, faced]) => ({ name, faced, lost: faced.filter((battle) => battle.result === "lost").length })).filter((one) => one.lost * 2 > one.faced.length).sort((a, b) => b.lost / b.faced.length - a.lost / a.faced.length)[0];
                return listRow({ main: named(one.name), aside: `${record(one.with_)}${worst ? ` · worst against ${worst.name} (${record(worst.faced)})` : ""}` });
              })
            )
          );
        }
        const day = new Intl.DateTimeFormat([], { month: "short", day: "numeric" });
        const recent = battles.slice(maximized ? -60 : -(settings.count || 8)).reverse();
        wrap.append(
          section(
            "Battles",
            recent.map((battle) => listRow({ figure: element("span", battle.result === "won" ? "champ-up" : "champ-down", battle.result === "won" ? "W" : "L"), main: `${(battle.brought ?? []).join(", ") || "Yours not marked"} against ${sidesOf(battle).join(", ") || "an opponent not recorded"}`, clamp: false, aside: [battle.team, day.format(new Date(battle.at))].filter(Boolean).join(" · ") }))
          )
        );
        body.replaceChildren(wrap);
      });
    },
  });
}
