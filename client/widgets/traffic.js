"use strict";
// Pittsburgh traffic, from a source of kind "pgh_traffic" (joined in
// config.toml). Two things, kept apart because they know different things:
//
//   The commute  the drive between home and work as a router that knows the
//                traffic gives it (TomTom): how long right now, what traffic
//                is adding, where along the way it is jammed. That is the
//                whole verdict on the drive; nothing else is laid over it but
//                an incident that is on the way, the way you are going, and
//                in the way.
//   The city     what PennDOT's overhead signs within reach of downtown show
//                (the minutes to somewhere), and the incidents PennDOT lists
//                that are both near and new.
//
// Widgets share what is picked ("sign", "incident", "way") so a tap in one
// shows in the others.
{
  const SOURCE = { key: "source", label: "Traffic from", type: "source", kind: "pgh_traffic", default: "traffic" };

  // Downtown, and how far from it still counts as Pittsburgh. PennDOT's list
  // runs to the state line; a sign forty miles out says nothing about here.
  const DOWNTOWN = [40.4406, -79.9959];
  const SIGN_REACH_MILES = 12;
  const INCIDENT_REACH_MILES = 20;
  // PennDOT leaves notices up for years (debris on a back road since 2015).
  // An incident is current if it began within this long.
  const CURRENT_DAYS = 3;

  // Words on the signs that read better written out, and ones kept in capitals.
  const WORDS = { SQ: "Squirrel", TNL: "Tunnel", FT: "Fort", BR: "Bridge", RD: "Rd", MT: "Mt" };
  const CAPITALS = new Set(["PA", "US", "SR", "WB", "EB", "NB", "SB", "N", "S", "E", "W"]);
  const tidy = (text) =>
    String(text ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .split(" ")
      .map((word) => {
        const upper = word.toUpperCase();
        if (WORDS[upper]) return WORDS[upper];
        if (upper === "VIA") return "via";
        if (CAPITALS.has(upper) || /\d/.test(word)) return upper;
        // Each part of "Carnegie-Greentree" takes a capital; so does McKees.
        return upper
          .split("-")
          .map((part) => {
            const plain = part.charAt(0) + part.slice(1).toLowerCase();
            return /^Mc[a-z]/.test(plain) ? `Mc${plain.charAt(2).toUpperCase()}${plain.slice(3)}` : plain;
          })
          .join("-");
      })
      .join(" ");

  // The drive times on one sign's message: "TRAVEL TIME TO<br/>DOWNTOWN<br/>5 MI 6 MIN"
  // and its many cousins become [{ to, miles, minutes }].
  function timesOn(text) {
    const times = [];
    let pending = "";
    let via = "";
    for (const raw of String(text ?? "").split(/<br\s*\/?>/i)) {
      const line = raw.replace(/\s+/g, " ").trim().toUpperCase();
      if (!line) continue;
      const found = line.match(/^(.*?)\s*(?:(\d+(?:\.\d+)?)\s*MI(?:LES?)?\s+)?(\d+)\s*MINS?$/);
      if (found) {
        let to = found[1].trim();
        if (!to || to.startsWith("VIA")) to = [pending, to].filter(Boolean).join(" ");
        if (via && !to.includes("VIA")) to = `${to} ${via}`;
        if (to) times.push({ to: tidy(to), miles: found[2] ? Number(found[2]) : null, minutes: Number(found[3]) });
        continue;
      }
      let words = line.replace(/^TRAVEL\s+TIME\b/, "").replace(/^TIME\b/, "").trim();
      const viaTo = words.match(/^(VIA \S+) TO\b(.*)$/);
      if (viaTo) {
        via = viaTo[1];
        words = viaTo[2].trim();
      }
      words = words.replace(/^TO\b/, "").trim();
      if (!words) continue;
      pending = pending && words.startsWith("VIA") ? `${pending} ${words}` : words;
    }
    return times;
  }

  // "11/23/26, 12:29 PM" as a moment.
  function when(text) {
    const found = String(text ?? "").match(/(\d+)\/(\d+)\/(\d+),?\s+(\d+):(\d+)\s*(AM|PM)/i);
    if (!found) return null;
    let hour = Number(found[4]) % 12;
    if (found[6].toUpperCase() === "PM") hour += 12;
    return new Date(2000 + Number(found[3]), Number(found[1]) - 1, Number(found[2]), hour, Number(found[5]));
  }
  const ago = (date) => {
    if (!date) return "";
    const minutes = Math.round((Date.now() - date.getTime()) / 60000);
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    if (minutes < 60 * 24) return `${Math.round(minutes / 60)} h ago`;
    return date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
  };

  // "I-79S" as "I-79 south".
  const ROAD_WAYS = { N: "north", S: "south", E: "east", W: "west" };
  const roadName = (road) => {
    const found = String(road ?? "").match(/^(.*\d)([NSEW])$/);
    return found ? `${found[1]} ${ROAD_WAYS[found[2]]}` : tidy(road);
  };
  const roadOf = (road) => String(road ?? "").replace(/[NSEW]$/, "");

  // Where a sign stands: "155 -- Red Mud Hollow I-79S" is "Red Mud Hollow".
  const placeOf = (sign) => {
    let place = String(sign.name ?? "").split(" -- ").slice(1).join(" -- ");
    if (sign.road && place.endsWith(sign.road)) place = place.slice(0, -sign.road.length);
    place = place.split(",")[0].replace(/\bVMS\b/i, "").replace(/\s+-(?=\S)/g, "-").replace(/\s+/g, " ").trim();
    return tidy(place) || "a sign";
  };

  // Miles between two places, near enough over a city.
  const SQUEEZE = Math.cos((40.45 * Math.PI) / 180);
  const xy = ([lat, lon]) => [lon * SQUEEZE * 69, lat * 69];
  const milesBetween = (a, b) => (a && b ? Math.hypot(xy(a)[0] - xy(b)[0], xy(a)[1] - xy(b)[1]) : Infinity);

  // What a stretch should take with nobody on it, from the speed the road is
  // signed for. PennDOT gives no usual time, so this is the yardstick.
  const LIMITS = { "I-79": 60, "PA-28": 55 };
  const limitOf = (road) => {
    const name = roadOf(road);
    if (LIMITS[name]) return LIMITS[name];
    if (/^I-\d/.test(name)) return 55;
    return /^(US|PA)-\d/.test(name) ? 45 : 35;
  };
  // How a stretch stands against that. A sign gives whole miles and whole
  // minutes, so a short stretch is rough: it takes two minutes over, and a
  // good part more than it should, before it is called slow at all.
  //   { delay: minutes over, or null where the sign gives no distance,
  //     word, colour, rank: 0 clear, 1 unknown, 2 slow, 3 heavy }
  const standingOf = (time, road) => {
    if (!time.miles) return { delay: null, word: "no distance on the sign", colour: "muted", rank: 1 };
    const clear = (time.miles / limitOf(road)) * 60;
    const delay = Math.round(time.minutes - clear);
    const over = time.minutes / clear;
    if (delay >= 5 && over >= 1.8) return { delay, word: "heavy", colour: "red", rank: 3 };
    if (delay >= 2 && over >= 1.4) return { delay, word: "slow", colour: "peach", rank: 2 };
    return { delay: Math.max(delay, 0), word: "clear", colour: "green", rank: 0 };
  };

  // What an incident's own words say of it: which way, and whether it is in
  // the way at all.
  const wayOf = (incident) => {
    const found = String(incident.description ?? "").match(/\b(north|south|east|west)bound\b/i);
    return found ? found[1].toLowerCase() : null;
  };
  const blocksOf = (incident) => incident.closed || !/no lanes? blocked/i.test(incident.description ?? "");

  // The source's data made whole: each sign near enough with its place,
  // position and times, each drive time with its sign and how it stands, the
  // incidents that are current and the ones long left up, and the commute.
  async function trafficOf(load, settings) {
    const data = await load(settings.source || "traffic");
    if (!Array.isArray(data?.signs) || !Array.isArray(data?.incidents)) throw new Error("No traffic data from 511PA yet");
    const where = new Map((data.sign_places || []).map(([id, lat, lon]) => [String(id), [lat, lon]]));
    const incidentWhere = new Map((data.incident_places || []).map(([id, lat, lon]) => [String(id), [lat, lon]]));
    const signs = data.signs
      .map((sign) => ({
        ...sign,
        id: String(sign.id),
        place: placeOf(sign),
        at: where.get(String(sign.id)),
        seen: when(sign.updated),
        times: [sign.message, sign.message2, sign.message3].flatMap(timesOn),
      }))
      .filter((sign) => sign.times.length && milesBetween(sign.at, DOWNTOWN) <= SIGN_REACH_MILES);
    const times = signs.flatMap((sign) =>
      sign.times.map((time, index) => ({ ...time, sign, key: `${sign.id}:${index}`, stands: standingOf(time, sign.road) }))
    );
    const listed = data.incidents.map((incident) => {
      const began = when(incident.started);
      return {
        ...incident,
        id: String(incident.id),
        at: incidentWhere.get(String(incident.id)),
        seen: when(incident.updated),
        began,
        heading: wayOf(incident),
        blocks: blocksOf(incident),
        major: /major/i.test(incident.type || ""),
        current: Boolean(began) && Date.now() - began.getTime() < CURRENT_DAYS * 24 * 3600 * 1000,
      };
    });
    const near = listed.filter((incident) => milesBetween(incident.at, DOWNTOWN) <= INCIDENT_REACH_MILES);
    const incidents = near.filter((incident) => incident.current);
    // Long left up, or too far off to matter here: counted, never shown as news.
    const standing = listed.filter((incident) => !incidents.includes(incident));

    // The commute source adds the drive both ways, each a list of routes (the
    // first is the one the router prefers), with the line as [lat, lon]. A
    // router that knows the traffic gives the time now as `seconds`, the time
    // with clear roads beside it, and the jammed stretches as places along
    // the line. One that lists its turns as `steps` ([street, road number,
    // how far along]) has its roads worked out here.
    const roadsOf = (route) => {
      const steps = route.steps || [];
      const stretches = steps.length
        ? steps.map(([street, number, at], index) => [number || street, (steps[index + 1]?.[2] ?? at) - at])
        : (route.roads || []).map(([name, ref, length]) => [name || ref, length]);
      const lengths = new Map();
      for (const [name, length] of stretches) {
        const road = tidy(name);
        if (road) lengths.set(road, (lengths.get(road) || 0) + length);
      }
      // The two longest, in the order they are driven (a Map keeps that).
      const longest = new Set([...lengths].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([road]) => road));
      return [...lengths.keys()].filter((road) => longest.has(road));
    };
    const way = (raw, key, label) =>
      raw && Array.isArray(raw.routes) && raw.routes.length
        ? {
            key,
            label,
            routes: raw.routes.map((route) => {
              const line = (route.line || []).map(([lon, lat]) => [lat, lon]);
              const minutes = route.seconds / 60;
              const clearMinutes = route.clear_seconds ? route.clear_seconds / 60 : null;
              return {
                miles: route.miles / 1609.34,
                minutes,
                clearMinutes,
                added: clearMinutes === null ? null : Math.max(Math.round(minutes) - Math.round(clearMinutes), 0),
                line,
                roads: roadsOf(route),
                jams: (route.jams || []).map(([from, to, size, seconds]) => ({ points: line.slice(from, to + 1), size, minutes: seconds / 60 })).filter((jam) => jam.points.length > 1),
              };
            }),
            from: raw.from && [raw.from[1], raw.from[0]],
            to: raw.to && [raw.to[1], raw.to[0]],
          }
        : null;
    const commute = [way(data.to_work, "work", "To work"), way(data.to_home, "home", "Home")].filter(Boolean);
    // For each way, the incidents that bear on the drive: on the preferred
    // route itself, going the same way, and blocking something.
    for (const one of commute) {
      one.incidents = incidents.filter((incident) => incident.blocks && onTheWay(incident, one.routes[0].line));
    }
    return { signs, times, incidents, standing, commute };
  }

  // Whether an incident is on a line of [lat, lon] and, where it says which
  // way it faces, the line runs that way past it.
  const ON_ROUTE_MILES = 0.15;
  function onTheWay(incident, line) {
    if (!incident.at || line.length < 2) return false;
    const [px, py] = xy(incident.at);
    let best = Infinity;
    let at = 0;
    for (let i = 1; i < line.length; i++) {
      const [ax, ay] = xy(line[i - 1]);
      const [bx, by] = xy(line[i]);
      const dx = bx - ax;
      const dy = by - ay;
      const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      const far = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (far < best) {
        best = far;
        at = i;
      }
    }
    if (best > ON_ROUTE_MILES) return false;
    if (!incident.heading) return true;
    // The way the line is going over the mile or so round that point.
    const [fx, fy] = xy(line[Math.max(at - 8, 0)]);
    const [tx, ty] = xy(line[Math.min(at + 8, line.length - 1)]);
    const going = { east: tx - fx, west: fx - tx, north: ty - fy, south: fy - ty }[incident.heading];
    return going > 0;
  }

  // Which way of the commute matters now: to work in the morning, home after.
  const wayNow = () => (new Date().getHours() >= 3 && new Date().getHours() < 12 ? "work" : "home");

  const mostDelayed = (a, b) => b.stands.rank - a.stands.rank || (b.stands.delay ?? 0) - (a.stands.delay ?? 0) || b.minutes - a.minutes;
  const delayText = (stands) => (stands.delay === null ? "" : stands.rank >= 2 ? `+${stands.delay} min` : "clear");
  const incidentTitle = (incident) => {
    const what = String(incident.description ?? "").split(/ on | at /i)[0].trim();
    return `${tidy(what || "Incident")} on ${roadName(incident.road)}${incident.heading ? ` ${incident.heading}bound` : ""}`;
  };
  // What an incident is doing to the road, in a word or two.
  const incidentEffect = (incident) => (incident.closed ? "closed" : !incident.blocks ? "no lanes blocked" : tidy(incident.lanes).toLowerCase());

  // Sizes are held between a floor and a ceiling: a tile's text grows with
  // the tile, and stops growing when the widget fills the screen.
  const STYLES = `
    .traffic-green { color: var(--green); }
    .traffic-peach { color: var(--peach); }
    .traffic-red { color: var(--red); }
    .traffic-muted { color: var(--muted); }
    .traffic-note { color: var(--muted); font-size: clamp(0.85rem, 4.5cqw, 1rem); }
    .traffic-heading { margin: 1.2rem 0 0.2rem; color: var(--muted); font-size: 0.85rem; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; }
    .traffic-label { color: var(--muted); font-size: 0.95rem; margin-top: 0.6rem; }
    .traffic-said { font-size: 1.1rem; line-height: 1.5; }
    .traffic-sign { display: inline-block; padding: 0.8rem 1.2rem; border: 1px solid var(--line); border-radius: 0.6rem; background: var(--surface); color: var(--peach); font-weight: 600; letter-spacing: 0.06em; text-align: center; line-height: 1.5; }
    .traffic-minutes { display: inline-flex; align-items: baseline; gap: 0.25rem; min-width: 3.6rem; }
    .traffic-minutes small { color: var(--muted); font-size: 0.7em; font-weight: 400; }
    .traffic-key { display: flex; flex-wrap: wrap; gap: 0.3rem 1.1rem; font-size: 0.85rem; }
  `;

  // "13 min", for the front of a row.
  const minutesFigure = (minutes) => {
    const figure = element("span", "traffic-minutes");
    figure.append(String(Math.round(minutes)), element("small", "", "min"));
    return figure;
  };

  // A drive time's page: the figures, everything its sign shows, and where it is.
  function timePage(key, context) {
    const { load, settings, go, here } = context;
    return async (content, close) => {
      const { times } = await trafficOf(load, settings);
      const time = times.find((other) => other.key === key);
      if (!time) throw new Error("That sign is no longer showing this drive time.");
      const board = element("div", "traffic-sign");
      for (const raw of [time.sign.message, time.sign.message2, time.sign.message3].filter(Boolean)) {
        for (const line of raw.split(/<br\s*\/?>/i)) {
          if (line.trim()) board.append(element("div", "", line.replace(/\s+/g, " ").trim()));
        }
      }
      const clear = time.miles ? Math.round((time.miles / limitOf(time.sign.road)) * 60) : null;
      content.append(
        facts([
          ["Takes now", `${time.minutes} min`],
          ["At the speed limit", clear ? `about ${clear} min` : undefined],
          ["Distance", time.miles ? `${time.miles} mi` : undefined],
          ["Standing", time.stands.rank >= 2 ? `${time.stands.word}, ${time.stands.delay} min over` : time.stands.word],
          ["Road", roadName(time.sign.road)],
          ["Sign at", time.sign.place],
          ["Sign updated", ago(time.sign.seen)],
        ]),
        element("div", "traffic-label", "What the sign says now"),
        board,
        element("div", "traffic-note", "A sign gives whole miles and whole minutes, so a short stretch is only roughly judged.")
      );
      if (here("traffic-map") && time.sign.at) {
        const buttons = element("div", "button-row");
        buttons.append(
          actionButton("Show on the map", () => {
            close();
            go(null, { widget: here("traffic-map"), values: { sign: time.sign.id, incident: null } });
          })
        );
        content.append(buttons);
      }
    };
  }

  // An incident's page.
  function incidentPage(id, context) {
    const { load, settings, go, here } = context;
    return async (content, close) => {
      const found = await trafficOf(load, settings);
      const incident = [...found.incidents, ...found.standing].find((other) => other.id === id);
      if (!incident) throw new Error("That incident has been cleared.");
      const ends = when(incident.ends);
      content.append(
        facts([
          ["Road", `${roadName(incident.road)}${incident.heading ? `, ${incident.heading}bound` : ""}`],
          ["County", incident.county],
          ["Lanes", incident.closed ? "Road closed" : !incident.blocks ? "None blocked" : tidy(incident.lanes) || undefined],
          ["Began", incident.began ? `${incident.started} (${ago(incident.began)})` : incident.started],
          ["Expected to end", ends ? ends.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }) : undefined],
          ["Last update", ago(incident.seen)],
        ]),
        element("p", "traffic-said", incident.description || "")
      );
      if (incident.detour) content.append(element("p", "traffic-said", `Detour: ${incident.detour}`));
      if (here("traffic-map") && incident.at && incident.current) {
        const buttons = element("div", "button-row");
        buttons.append(
          actionButton("Show on the map", () => {
            close();
            go(null, { widget: here("traffic-map"), values: { incident: incident.id, sign: null } });
          })
        );
        content.append(buttons);
      }
    };
  }

  // "13 min  Squirrel Hill Tunnel  from Greensburg Pike, I-376 west   +9 min"
  function timeRow(time, onTap) {
    const main = element("span");
    main.append(element("strong", "", `To ${time.to}`), `  from ${time.sign.place}, ${roadName(time.sign.road)}`);
    return listRow({ figure: minutesFigure(time.minutes), main, aside: element("span", `traffic-${time.stands.colour}`, delayText(time.stands)), onTap });
  }

  function incidentRow(incident, onTap) {
    const main = element("span");
    main.append(element("strong", "", incidentTitle(incident)), `  ${incident.county} County · ${ago(incident.began) || incident.started}`);
    const mark = element("span", incident.closed ? "traffic-red" : incident.blocks ? "traffic-peach" : "traffic-muted");
    mark.append(icon(incident.closed ? "octagon-x" : "triangle-alert"));
    return listRow({ figure: mark, main, aside: incidentEffect(incident), onTap });
  }

  // Google Maps with the drive in.
  const mapsLink = (way) =>
    way.from && way.to
      ? `https://www.google.com/maps/dir/?api=1&origin=${way.from[0].toFixed(5)},${way.from[1].toFixed(5)}&destination=${way.to[0].toFixed(5)},${way.to[1].toFixed(5)}&travelmode=driving`
      : null;
  const by = (route) => (route.roads.length ? `by ${route.roads.join(", then ")}` : "");
  // What traffic is doing to a route, and the colour to say it in. The
  // yardstick is the router's time for the same drive on empty roads, so a
  // few minutes over is an ordinary day and not a jam.
  const trafficOn = (route) => {
    if (route.added === null) return { text: "Time with clear roads; this router does not know the traffic", colour: "muted" };
    if (route.added <= 2) return { text: "Roads are clear", colour: "green" };
    if (route.added >= 10) return { text: `Heavy traffic: ${route.added} min slower than clear roads`, colour: "red" };
    return { text: `${route.added} min slower than clear roads`, colour: "peach" };
  };

  registerWidget("traffic-commute", {
    name: "My commute",
    description: "The drive between home and work, both ways: how long it takes right now, what traffic is adding, and anything blocking the way.",
    accent: "var(--mauve)",
    title: "My commute",
    size: [5, 5],
    settings: [{ ...SOURCE, default: "commute" }],
    styles: `
      .traffic-commute { display: flex; flex-direction: column; gap: clamp(0.9rem, 5cqh, 2rem); }
      .traffic-commute-way { display: flex; flex-direction: column; gap: 0.2rem; }
      .traffic-commute-way.later { opacity: 0.75; }
      .traffic-commute-head { display: flex; align-items: baseline; gap: 0.8rem; }
      .traffic-commute-label { font-size: clamp(0.9rem, 4.5cqw, 1.2rem); color: var(--muted); text-transform: uppercase; letter-spacing: 0.08em; }
      .traffic-commute-figure { display: flex; align-items: baseline; gap: 0.4rem; font-size: clamp(2.6rem, min(15cqh, 13cqw), 5rem); font-weight: 300; line-height: 1; }
      .traffic-commute-unit { font-size: clamp(0.9rem, 4cqw, 1.2rem); color: var(--muted); }
      .traffic-commute-state { font-size: clamp(1rem, 4.6cqw, 1.35rem); font-weight: 500; }
      .traffic-commute-block { display: flex; align-items: center; gap: 0.5rem; font-size: clamp(0.9rem, 4cqw, 1.1rem); }
    ` + STYLES,
    render(context) {
      const { body, settings, refresh, load, number, detail, maximized, open, go, here } = context;
      refresh(60, async () => {
        const { commute } = await trafficOf(load, { ...settings, source: settings.source || "commute" });
        if (!commute.length) throw new Error("No route between home and work yet");
        const wrap = element("div", "traffic-commute");
        // The way that matters now comes first.
        const ways = [...commute].sort((a, b) => (b.key === wayNow()) - (a.key === wayNow()));
        for (const [index, way] of ways.entries()) {
          const best = way.routes[0];
          const other = way.routes[1];
          const state = trafficOn(best);
          const block = element("div", index ? "traffic-commute-way later" : "traffic-commute-way");
          const head = element("div", "traffic-commute-head");
          const figure = element("div", "traffic-commute-figure");
          figure.append(number(`commute:${way.key}`, Math.round(best.minutes)), element("span", "traffic-commute-unit", "min"));
          head.append(element("span", "traffic-commute-label", way.label), figure);
          block.append(head, element("div", `traffic-commute-state traffic-${state.colour}`, state.text));
          block.append(element("div", "traffic-note", `${best.miles.toFixed(1)} mi ${by(best)}`));
          if (other) block.append(element("div", "traffic-note", `Or ${Math.round(other.minutes)} min ${by(other)}`));
          for (const incident of way.incidents) {
            const line = element("div", `traffic-commute-block traffic-${incident.closed ? "red" : "peach"}`);
            line.append(icon(incident.closed ? "octagon-x" : "triangle-alert"), `${incidentTitle(incident)}: ${incidentEffect(incident) || "on your way"}`);
            block.append(line);
          }
          if (maximized) {
            const rows = element("div");
            rows.append(...way.incidents.map((incident) => incidentRow(incident, () => detail(incidentTitle(incident), incidentPage(incident.id, context), { live: true }))));
            const buttons = element("div", "button-row");
            if (here("traffic-map")) buttons.append(actionButton("Show on the map", () => go(null, { widget: here("traffic-map"), values: { way: way.key } }), "button primary"));
            const link = mapsLink(way);
            if (link) buttons.append(actionButton("Open in Google Maps", () => open(link)));
            block.append(rows, buttons);
          }
          wrap.append(block);
        }
        if (maximized) {
          const live = commute.every((way) => way.routes[0].added !== null);
          wrap.append(
            element(
              "div",
              "traffic-note",
              live
                ? "Times are TomTom's for the drive as it is now, taken every five minutes, with the time on clear roads to set against it. An incident is listed only if PennDOT places it on your way, going your way, and blocking something."
                : "Times are for clear roads: this router does not know the traffic."
            )
          );
        }
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("traffic-summary", {
    name: "Pittsburgh traffic",
    description: "How many of the stretches PennDOT's signs time, within twelve miles of downtown, are running slow, which is worst, and the incidents that are new.",
    accent: "var(--green)",
    title: "Pittsburgh roads",
    size: [4, 3],
    settings: [SOURCE],
    styles: `
      .traffic-summary { display: flex; flex-direction: column; gap: 0.4rem; }
      .traffic-summary-figure { display: flex; align-items: baseline; gap: 0.6rem; font-size: clamp(2.2rem, min(26cqh, 14cqw), 4.5rem); font-weight: 300; line-height: 1; }
      .traffic-summary-unit { font-size: clamp(0.9rem, 5cqw, 1.2rem); color: var(--muted); }
      .traffic-summary-word { font-size: clamp(0.95rem, 3.6cqw, 1.3rem); font-weight: 500; }
      .traffic-summary-counts { display: flex; flex-wrap: wrap; gap: 0.2rem 1rem; font-size: clamp(0.85rem, 3.2cqw, 1.05rem); }
    ` + STYLES,
    render(context) {
      const { body, settings, refresh, load, number, detail, maximized } = context;
      refresh(60, async () => {
        const { times, incidents, standing } = await trafficOf(load, settings);
        const judged = times.filter((time) => time.stands.delay !== null);
        const delayed = judged.filter((time) => time.stands.rank >= 2).sort(mostDelayed);
        const count = (rank) => judged.filter((time) => time.stands.rank === rank).length;
        const worst = delayed[0];
        const wrap = element("div", "traffic-summary");
        const figure = element("div", "traffic-summary-figure");
        figure.append(number("delayed", delayed.length), element("span", "traffic-summary-unit", `of ${judged.length} timed stretches ${delayed.length === 1 ? "is" : "are"} slow`));
        const word = !judged.length
          ? element("div", "traffic-summary-word traffic-muted", "No drive times on the signs right now")
          : worst
            ? element("div", `traffic-summary-word traffic-${worst.stands.colour}`, `Worst: to ${worst.to} from ${worst.sign.place}, ${worst.stands.delay} min over`)
            : element("div", "traffic-summary-word traffic-green", "Every timed stretch is clear");
        const counts = element("div", "traffic-summary-counts");
        counts.append(
          element("span", "traffic-green", `${count(0)} clear`),
          element("span", "traffic-peach", `${count(2)} slow`),
          element("span", "traffic-red", `${count(3)} heavy`),
          element("span", incidents.length ? "traffic-peach" : "traffic-muted", `${incidents.length} new ${incidents.length === 1 ? "incident" : "incidents"}`)
        );
        wrap.append(figure, word, counts);
        if (maximized) {
          if (delayed.length) {
            wrap.append(element("div", "traffic-heading", "Slow now"));
            wrap.append(...delayed.map((time) => timeRow(time, () => detail(`To ${time.to}`, timePage(time.key, context), { live: true }))));
          }
          if (incidents.length) {
            wrap.append(element("div", "traffic-heading", "New incidents"));
            wrap.append(...incidents.map((incident) => incidentRow(incident, () => detail(incidentTitle(incident), incidentPage(incident.id, context), { live: true }))));
          }
          wrap.append(
            element(
              "div",
              "traffic-note",
              `From PennDOT's overhead signs within ${SIGN_REACH_MILES} miles of downtown. Slow means at least two minutes, and a good part, over what the stretch takes at the speed limit. ${standing.length} older or distant notices are left out.`
            )
          );
        }
        body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("traffic-times", {
    name: "Pittsburgh drive times",
    description: "The drive times PennDOT's signs within twelve miles of downtown are showing, the most delayed first. Tap one for its sign.",
    accent: "var(--peach)",
    title: "Drive times",
    size: [5, 5],
    settings: [SOURCE, { key: "count", label: "Rows", type: "number", default: 6 }],
    styles: `.traffic-times { display: flex; flex-direction: column; gap: 0.8rem; }` + STYLES,
    render(context) {
      const { body, settings, refresh, load, detail, maximized, picked } = context;
      let road = "all";
      let order = "delay";
      let all = [];
      const ORDERS = { delay: mostDelayed, short: (a, b) => a.minutes - b.minutes, road: (a, b) => String(a.sign.road).localeCompare(String(b.sign.road)) || a.minutes - b.minutes };
      const draw = () => {
        const wrap = element("div", "traffic-times");
        const roads = [...new Set(all.map((time) => roadOf(time.sign.road)))].filter((name) => /^(I|US|PA)-\d/.test(name)).sort();
        if (maximized) {
          wrap.append(
            choice([["all", "All roads"], ...roads.map((name) => [name, name])], road, (value) => {
              road = value;
              draw();
            }),
            choice([["delay", "Most delayed first"], ["short", "Shortest first"], ["road", "By road"]], order, (value) => {
              order = value;
              draw();
            })
          );
        }
        const shown = all.filter((time) => road === "all" || roadOf(time.sign.road) === road).sort(ORDERS[order]);
        if (!shown.length) {
          wrap.append(message("No drive times on the signs right now"));
          return body.replaceChildren(wrap);
        }
        const chosen = picked("sign");
        const rows = element("div");
        rows.append(
          ...(maximized ? shown : shown.slice(0, settings.count || 6)).map((time) => {
            const row = timeRow(time, () => detail(`To ${time.to}`, timePage(time.key, context), { live: true }));
            row.classList.toggle("picked", time.sign.id === chosen);
            return row;
          })
        );
        wrap.append(rows);
        if (maximized) wrap.append(element("div", "traffic-note", "Minutes are what the overhead sign shows. What follows is how far over the speed limit's time that is; a sign with no distance cannot be judged."));
        body.replaceChildren(wrap);
      };
      refresh(60, async () => {
        all = (await trafficOf(load, settings)).times;
        draw();
      });
    },
  });

  registerWidget("traffic-incidents", {
    name: "Pittsburgh traffic incidents",
    description: "Crashes, closures and the like that PennDOT has listed in the last few days within twenty miles of downtown. Notices left up for months are kept apart.",
    accent: "var(--red)",
    title: "Incidents",
    size: [4, 5],
    settings: [SOURCE],
    styles: `.traffic-incidents { display: flex; flex-direction: column; gap: 0.6rem; }` + STYLES,
    render(context) {
      const { body, settings, refresh, load, detail, setTitle, notice, picked, maximized } = context;
      let known = null;
      refresh(60, async () => {
        const { incidents, standing } = await trafficOf(load, settings);
        const ids = new Set(incidents.map((incident) => incident.id));
        if (known && [...ids].some((id) => !known.has(id))) notice();
        known = ids;
        setTitle(incidents.length ? `Incidents: ${incidents.length}` : "Incidents");
        const wrap = element("div", "traffic-incidents");
        const row = (incident) => {
          const made = incidentRow(incident, () => detail(incidentTitle(incident), incidentPage(incident.id, context), { live: true }));
          made.classList.toggle("picked", incident.id === picked("incident"));
          return made;
        };
        if (incidents.length) {
          // What is closed first, then what blocks a lane, then the newest.
          const sorted = [...incidents].sort((a, b) => Number(b.closed) - Number(a.closed) || Number(b.blocks) - Number(a.blocks) || (b.began?.getTime() ?? 0) - (a.began?.getTime() ?? 0));
          const rows = element("div");
          rows.append(...sorted.map(row));
          wrap.append(rows);
        } else {
          wrap.append(message("Nothing new round Pittsburgh"));
        }
        if (standing.length) {
          wrap.append(element("div", "traffic-note", `${standing.length} older or distant notices${maximized ? ", left up by PennDOT for more than a few days or over twenty miles out:" : " not shown"}`));
          if (maximized) {
            const rows = element("div");
            rows.append(...standing.map(row));
            wrap.append(rows);
          }
        }
        body.replaceChildren(wrap);
      });
    },
  });

  // Jams along a route, by how bad the router says each is.
  const JAM_COLOURS = { 1: "peach", 2: "red", 3: "red" };

  registerWidget("traffic-map", {
    name: "Pittsburgh traffic map",
    description: "A map of the traffic. Of the city: PennDOT's drive-time signs coloured by how they stand, and new incidents. Or kept to the commute: the drive one way, with the jammed stretches marked.",
    accent: "var(--green)",
    title: "Traffic map",
    size: [7, 8],
    settings: [SOURCE, { key: "commute", label: "Keep to my commute (use the commute source)", type: "toggle", default: false }],
    styles: `
      .traffic-map { display: flex; gap: 1.4rem; width: 100%; height: 100%; }
      .traffic-map-box { position: relative; flex: 1; min-width: 0; min-height: 0; }
      .traffic-map-side { flex: none; display: flex; flex-direction: column; gap: 0.8rem; width: min(24rem, 38%); min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .traffic-map-way { font-size: 1.2rem; font-weight: 500; }
      @media (orientation: portrait) {
        .traffic-map.full { flex-direction: column; }
        .traffic-map.full .traffic-map-side { width: auto; max-height: 45%; }
      }
    ` + STYLES,
    render(context) {
      const { body, settings, refresh, load, detail, maximized, map, picked, pick, setTitle } = context;
      const wrap = element("div", maximized ? "traffic-map full" : "traffic-map");
      const box = element("div", "traffic-map-box");
      const side = element("div", "traffic-map-side");
      wrap.append(box);
      if (maximized) wrap.append(side);
      const key = (entries) => {
        const legend = element("div", "traffic-key");
        for (const [colour, text, shape] of entries) {
          const entry = element("span", `traffic-${colour}`);
          entry.append(icon(shape || "circle"), ` ${text}`);
          legend.append(entry);
        }
        return legend;
      };
      const openIncident = (incident) => detail(incidentTitle(incident), incidentPage(incident.id, context), { live: true });
      const incidentMark = (incident) => {
        const chosen = incident.id === picked("incident");
        return {
          id: `incident ${incident.id}`,
          lat: incident.at[0],
          lon: incident.at[1],
          shape: "triangle",
          colour: chosen ? "text" : incident.closed ? "red" : "peach",
          size: chosen ? 1.6 : 1.2,
          label: chosen || maximized ? incidentTitle(incident) : "",
          onTap: maximized ? () => openIncident(incident) : undefined,
        };
      };

      // The drive one way: the route, its jams laid over it, the other way
      // the router offers drawn faint, and whatever blocks it.
      const drawCommute = (commute) => {
        const way = commute.find((one) => one.key === picked("way")) || commute.find((one) => one.key === wayNow()) || commute[0];
        const [best, other] = way.routes;
        setTitle(way.key === "work" ? "The drive to work" : "The drive home");
        const lines = [];
        if (other) lines.push({ points: other.line, colour: "muted", width: 3, opacity: 0.45 });
        lines.push({ points: best.line, colour: "accent", width: 5, opacity: 0.9 });
        lines.push(...best.jams.map((jam) => ({ points: jam.points, colour: JAM_COLOURS[jam.size] || "peach", width: 7, opacity: 1 })));
        const all = [...best.line, ...(other?.line || [])];
        const lats = all.map(([lat]) => lat);
        const lons = all.map(([, lon]) => lon);
        const pad = 0.012;
        const bounds = [[Math.min(...lats) - pad, Math.min(...lons) - pad], [Math.max(...lats) + pad, Math.max(...lons) + pad]];
        const home = way.key === "work" ? way.from : way.to;
        const work = way.key === "work" ? way.to : way.from;
        const ends = [[home, "Home"], [work, "Work"]].filter(([at]) => at).map(([at, label]) => ({ id: `end ${label}`, lat: at[0], lon: at[1], shape: "square", colour: "accent", size: 1.2, label }));
        const node = map("traffic", { bounds, lines, marks: [...ends, ...way.incidents.filter((incident) => incident.at).map(incidentMark)], moves: maximized });
        if (!box.contains(node)) box.append(node);
        if (!maximized) return;
        const state = trafficOn(best);
        side.replaceChildren(
          choice(commute.map((one) => [one.key, one.label]), way.key, (value) => pick("way", value)),
          element("div", "traffic-map-way", `${Math.round(best.minutes)} min, ${best.miles.toFixed(1)} mi ${by(best)}`),
          element("div", `traffic-${state.colour}`, state.text),
          key([["accent", "Your way"], ["peach", "Slow stretch"], ["red", "Jammed stretch"], ["muted", "The other way"], ["peach", "Something blocking it", "triangle-alert"]])
        );
        if (best.jams.length) {
          const jams = [...best.jams].sort((a, b) => b.minutes - a.minutes);
          side.append(element("div", "traffic-note", `${jams.length} slow ${jams.length === 1 ? "stretch" : "stretches"} on the way; the worst adds about ${Math.max(Math.round(jams[0].minutes), 1)} min.`));
        }
        if (other) side.append(element("div", "traffic-note", `The other way: ${Math.round(other.minutes)} min ${by(other)}`));
        if (way.incidents.length) {
          const rows = element("div");
          rows.append(...way.incidents.map((incident) => incidentRow(incident, () => openIncident(incident))));
          side.append(rows);
        }
      };

      // The city: the signs, each coloured by its worst stretch and named
      // only when that is slow, and the new incidents.
      const drawCity = ({ signs, times, incidents }) => {
        const chosenSign = picked("sign");
        const openSign = (sign) => {
          const worst = times.filter((time) => time.sign === sign).sort(mostDelayed)[0];
          if (worst) detail(`To ${worst.to}`, timePage(worst.key, context), { live: true });
        };
        const signMarks = signs.map((sign) => {
          const worst = times.filter((time) => time.sign === sign).sort(mostDelayed)[0];
          const chosen = sign.id === chosenSign;
          const slow = worst.stands.rank >= 2;
          return {
            id: `sign ${sign.id}`,
            lat: sign.at[0],
            lon: sign.at[1],
            shape: "dot",
            colour: chosen ? "text" : worst.stands.colour,
            size: chosen ? 1.6 : slow ? 1.2 : 0.9,
            label: chosen || (maximized && slow) ? `To ${worst.to} ${delayText(worst.stands)}` : "",
            onTap: maximized ? () => openSign(sign) : undefined,
          };
        });
        const lookAt = signs.find((sign) => sign.id === chosenSign)?.at || incidents.find((incident) => incident.id === picked("incident"))?.at;
        // With no bounds given the map fits what is drawn on it.
        const node = map("traffic", { marks: [...signMarks, ...incidents.filter((incident) => incident.at).map(incidentMark)], look: lookAt && [lookAt[0], lookAt[1], 13], moves: maximized });
        if (!box.contains(node)) box.append(node);
        if (!maximized) return;
        side.replaceChildren();
        if (chosenSign || picked("incident")) {
          const shown = element("div", "button-row");
          shown.append(
            actionButton("Show everything", () => {
              pick("sign", null);
              pick("incident", null);
            })
          );
          side.append(shown);
        }
        side.append(key([["green", "Clear"], ["peach", "Slow"], ["red", "Heavy"], ["muted", "No distance on the sign"], ["peach", "New incident", "triangle-alert"]]));
        const slow = times.filter((time) => time.stands.rank >= 2).sort(mostDelayed);
        side.append(element("div", "traffic-heading", slow.length ? "Slow now" : "Every timed stretch is clear"));
        const rows = element("div");
        rows.append(...slow.map((time) => timeRow(time, () => detail(`To ${time.to}`, timePage(time.key, context), { live: true }))));
        rows.append(...incidents.map((incident) => incidentRow(incident, () => openIncident(incident))));
        side.append(rows);
      };

      refresh(60, async () => {
        const found = await trafficOf(load, settings);
        if (settings.commute && found.commute.length) drawCommute(found.commute);
        else drawCity(found);
        if (!body.contains(wrap)) body.replaceChildren(wrap);
      });
    },
  });
}
