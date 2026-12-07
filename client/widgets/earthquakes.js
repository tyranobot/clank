"use strict";
// Earthquakes around the world, from the US Geological Survey (the `quakes_*`
// sources): a map of them over the lines where the Earth's plates meet, lists
// of the latest and the significant, the strongest of a stretch of time, how
// busy the Earth has been against its usual, and the ones near this device.
// Any earthquake, anywhere it appears, opens the same page: how hard the
// ground shook and the Survey's map of it, how many people felt it, the
// damage expected, how the fault moved, any tsunami notice, and the other
// earthquakes round it.
//
// One thing is the same on every widget here: the colour of an earthquake
// says how long ago it was (see AGES), and on a map its size says how strong.
{
  const HOUR = 3600e3;
  const DAY = 24 * HOUR;
  const KM_TO_MILES = 0.621371;

  // The stretches of time there is a source for. `floor` is the smallest
  // magnitude that source carries; the year's is asked for from a date.
  const WINDOWS = {
    day: { source: "quakes_day", label: "Day", say: "the past day", floor: 2.5 },
    week: { source: "quakes_week", label: "Week", say: "the past week", floor: 2.5 },
    month: { source: "quakes_month", label: "Month", say: "the past month", floor: 4.5 },
    year: { source: "quakes_year", label: "Year", say: "the past year", floor: 6, dated: true },
    significant: { source: "quakes_significant", label: "Significant", say: "the past month", floor: 0 },
  };
  const WINDOW_OPTIONS = [
    ["day", "The past day, magnitude 2.5 and up"],
    ["week", "The past week, magnitude 2.5 and up"],
    ["month", "The past month, magnitude 4.5 and up"],
    ["year", "The past year, magnitude 6 and up"],
  ];
  const WINDOW_CHOICES = ["day", "week", "month", "year"].map((key) => [key, WINDOWS[key].label]);

  // How long ago, as a colour: [within this long, palette name, class, words].
  const AGES = [
    [HOUR, "red", "quake-hour", "Past hour"],
    [DAY, "peach", "quake-day", "Past day"],
    [7 * DAY, "yellow", "quake-week", "Past week"],
    [Infinity, "subtext0", "quake-old", "Older"],
  ];
  const ageOf = (quake) => AGES.find(([span]) => Date.now() - quake.time < span);

  // The date the year's sources are asked from: a year back, to the first of
  // a month, so that every display asks the same thing for a month at a time.
  const yearBack = () => {
    const now = new Date();
    return `${now.getFullYear() - 1}-${String(now.getMonth() + 1).padStart(2, "0")}-01`;
  };

  // What a source served, as a list fit to draw: only things with a place and
  // a time, each once, the newest first. The Survey withdraws an earthquake
  // now and then and sends some without a magnitude; neither may break a list.
  function tidy(data) {
    if (!Array.isArray(data?.quakes)) throw new Error("No earthquake data yet");
    const seen = new Set();
    const quakes = [];
    for (const quake of data.quakes) {
      if (!quake || typeof quake.id !== "string" || seen.has(quake.id)) continue;
      if (![quake.lat, quake.lon, quake.time].every(Number.isFinite)) continue;
      seen.add(quake.id);
      quakes.push({ ...quake, mag: Number.isFinite(quake.mag) ? quake.mag : null, depth: Number.isFinite(quake.depth) ? quake.depth : null });
    }
    return quakes.sort((a, b) => b.time - a.time);
  }

  async function quakesIn(load, which) {
    const window = WINDOWS[which] ?? WINDOWS.day;
    const quakes = tidy(await load(window.source, window.dated ? { quake_since: yearBack() } : {}));
    return window.dated ? quakes.filter((quake) => Date.now() - quake.time < 365 * DAY) : quakes;
  }

  // ---- Saying things about one earthquake ----

  const magText = (quake) => (quake.mag == null ? "?" : quake.mag.toFixed(1));
  const strength = (mag) =>
    mag == null ? "" : mag >= 8 ? "Great" : mag >= 7 ? "Major" : mag >= 6 ? "Strong" : mag >= 5 ? "Moderate" : mag >= 4 ? "Light" : mag >= 2 ? "Minor" : "Micro";
  // The Survey lists a few things that are not earthquakes: a quarry blast, an ice quake.
  const otherKind = (quake) => (quake.type && quake.type !== "earthquake" ? quake.type.charAt(0).toUpperCase() + quake.type.slice(1) : "");
  // "122 km NNE of Caluula, Somalia" with the distance in miles.
  const placeText = (quake) =>
    String(quake.place || "Somewhere unnamed").replace(/^(\d+(?:\.\d+)?) km /, (all, km) => `${Math.max(1, Math.round(km * KM_TO_MILES))} mi `);
  // The place alone, for a tile: "Caluula, Somalia".
  const shortPlace = (quake) => placeText(quake).replace(/^\d+ mi [NSEW]{1,3} of /, "");
  const titleOf = (quake) => `M ${magText(quake)}, ${placeText(quake)}`;

  const dateFormat = new Intl.DateTimeFormat([], { month: "short", day: "numeric" });
  const longDateFormat = new Intl.DateTimeFormat([], { month: "short", day: "numeric", year: "numeric" });
  const momentFormat = new Intl.DateTimeFormat([], { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" });
  const ago = (time) => {
    const passed = Math.max(0, Date.now() - time);
    if (passed < 90e3) return "just now";
    if (passed < HOUR) return `${Math.round(passed / 60e3)} min ago`;
    if (passed < DAY) return `${Math.round(passed / HOUR)} h ago`;
    if (passed < 14 * DAY) return `${Math.round(passed / DAY)} ${Math.round(passed / DAY) === 1 ? "day" : "days"} ago`;
    return (passed < 300 * DAY ? dateFormat : longDateFormat).format(new Date(time));
  };

  const depthWord = (km) => (km < 70 ? "shallow" : km < 300 ? "intermediate" : "deep");
  const depthText = (km) => (km == null ? "" : km < 1 ? "At the surface" : `${Math.round(km)} km (${Math.round(km * KM_TO_MILES)} mi), ${depthWord(km)}`);

  // How hard the ground shook, on the scale of twelve the Survey's maps use.
  const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII"];
  const SHAKING = ["", "Not felt", "Weak", "Weak", "Light", "Moderate", "Strong", "Very strong", "Severe", "Violent", "Extreme", "Extreme", "Extreme"];
  const shakingText = (value) => {
    const level = Math.min(12, Math.round(Number(value)));
    return Number.isFinite(level) && level >= 1 ? `${ROMAN[level]} · ${SHAKING[level]}` : "";
  };

  // The Survey's estimate of the harm done, which it gives as a colour.
  const ALERTS = {
    green: "Little or no damage expected",
    yellow: "Some damage possible",
    orange: "Significant damage likely",
    red: "Severe damage likely",
  };
  const alertNode = (level) => {
    if (!ALERTS[level]) return undefined;
    const node = element("span", `quake-alert ${level}`);
    node.append(element("span", "quake-dot"), ` ${ALERTS[level]}`);
    return node;
  };

  // How the two sides of the fault moved, from the angle of the slip.
  const faultText = (rake) => {
    const angle = Number(rake);
    if (rake == null || rake === "" || !Number.isFinite(angle)) return "";
    if (Math.abs(angle) <= 30 || Math.abs(angle) >= 150) return "Strike-slip: the sides slid past each other";
    return angle > 0 ? "Thrust: one side rode up over the other" : "Normal: one side dropped away";
  };

  // The energy the waves carried off, said as an explosion of that size.
  const energyText = (mag) => {
    if (mag == null || mag < 4) return "";
    const tons = 10 ** (1.5 * mag + 4.8) / 4.184e9;
    const round = (value) => (value >= 100 ? Math.round(value / 10) * 10 : value >= 10 ? Math.round(value) : Math.round(value * 10) / 10).toLocaleString();
    if (tons >= 1e6) return `About ${round(tons / 1e6)} million tons of TNT`;
    if (tons >= 1e3) return `About ${round(tons / 1e3)} thousand tons of TNT`;
    return `About ${round(tons)} tons of TNT`;
  };

  // ---- Where things are ----

  const radians = (degrees) => (degrees * Math.PI) / 180;
  function milesBetween(a, b) {
    const dLat = radians(b.lat - a.lat);
    const dLon = radians(b.lon - a.lon);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(dLon / 2) ** 2;
    return 3958.8 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  // Which way b lies from a, as a point of the compass.
  function wayTo(a, b) {
    const y = Math.sin(radians(b.lon - a.lon)) * Math.cos(radians(b.lat));
    const x = Math.cos(radians(a.lat)) * Math.sin(radians(b.lat)) - Math.sin(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.cos(radians(b.lon - a.lon));
    const degrees = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    return ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(degrees / 45) % 8];
  }
  const milesText = (miles) => `${Math.round(miles < 10 ? miles : miles < 1000 ? Math.round(miles / 5) * 5 : Math.round(miles / 10) * 10).toLocaleString()} mi`;
  const awayText = (home, quake) => `${milesText(milesBetween(home, quake))} ${wayTo(home, quake)}`;

  // Where this display is, as { lat, lon, sent }: the device's own position
  // when the widget is set to use it and the device will say, otherwise the
  // place in the config, which the weather source's reply carries. `sent` is
  // what to pass a source that takes a place. Null when neither is known:
  // then nothing here says how far away an earthquake was.
  async function whereAmI({ load, settings }) {
    const sent = await placeFor(settings);
    if ("latitude" in sent) return { lat: Number(sent.latitude), lon: Number(sent.longitude), sent };
    try {
      const weather = await load("weather");
      const [lat, lon] = [Number(weather?.latitude), Number(weather?.longitude)];
      return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon, sent } : null;
    } catch {
      return null;
    }
  }

  // The lines where the plates meet, for a map. A map without them is still
  // a map, so a failure here is not the widget's.
  async function plateLines(load) {
    try {
      const data = await load("quake_plates");
      const lines = [];
      for (const piece of Array.isArray(data?.lines) ? data.lines : []) {
        // A piece is one run of [longitude, latitude] points, or several.
        for (const run of Array.isArray(piece?.[0]?.[0]) ? piece : [piece]) {
          let points = [];
          for (const point of Array.isArray(run) ? run : []) {
            if (!Array.isArray(point) || !point.every(Number.isFinite)) continue;
            // A run that crosses the date line is cut there, or it would be
            // drawn right across the map.
            if (points.length && Math.abs(point[0] - points.at(-1)[1]) > 180) {
              if (points.length > 1) lines.push(points);
              points = [];
            }
            points.push([point[1], point[0]]);
          }
          if (points.length > 1) lines.push(points);
        }
      }
      return lines.map((points) => ({ points, colour: "mauve", width: 1.5, opacity: 0.45 }));
    } catch {
      return [];
    }
  }

  // How big an earthquake's dot is on a map: each whole magnitude is plainly
  // bigger than the last, and the smallest can still be found with a finger.
  const markSize = (mag) => Math.min(3, 0.42 + Math.max(0, (mag ?? 2.5) - 2.5) ** 1.6 * 0.16);

  // Marks for a map: the strongest are laid down first, so that a small one
  // on top of a great one can still be seen and pressed. `named` get their
  // magnitude written beside them.
  function marksOf(quakes, { chosen, named = [], onTap }) {
    const marks = [...quakes]
      .sort((a, b) => (b.mag ?? 0) - (a.mag ?? 0))
      .filter((quake) => quake.id !== chosen?.id)
      .map((quake) => ({
        id: quake.id,
        lat: quake.lat,
        lon: quake.lon,
        shape: "dot",
        colour: ageOf(quake)[1],
        size: markSize(quake.mag),
        label: named.includes(quake) ? `M ${magText(quake)}` : "",
        onTap: onTap ? () => onTap(quake) : undefined,
      }));
    if (chosen) {
      marks.push({ id: chosen.id, lat: chosen.lat, lon: chosen.lon, shape: "dot", colour: "text", size: markSize(chosen.mag) + 0.5, label: `M ${magText(chosen)}`, onTap: onTap ? () => onTap(chosen) : undefined });
    }
    return marks;
  }

  // What the colours mean, in a line: only those a stretch as long as
  // `oldest` can hold.
  function ageKey(oldest) {
    const key = element("div", "quake-key");
    AGES.forEach(([, , className, words], at) => {
      if (at > 0 && AGES[at - 1][0] >= oldest) return;
      const entry = element("span", className);
      entry.append(element("span", "quake-dot"), ` ${words}`);
      key.append(entry);
    });
    key.append(element("span", "", "Bigger is stronger"));
    return key;
  }

  // ---- A row, and the page behind it ----

  function quakeRow(quake, onTap, aside, short = false) {
    const main = element("span");
    main.append(element("strong", "", short ? shortPlace(quake) : placeText(quake)));
    if (otherKind(quake)) main.append(` · ${otherKind(quake)}`);
    // A mark on the ones the Survey expects damage from.
    if (quake.alert && quake.alert !== "green" && ALERTS[quake.alert]) main.append(" ", icon("triangle-alert", `quake-flag ${quake.alert}`));
    return listRow({ figure: element("span", `quake-mag ${ageOf(quake)[2]}`, magText(quake)), main, aside: aside ?? ago(quake.time), onTap });
  }

  // The Survey's account of an earthquake comes as a web page's markup. Only
  // its words are taken, a paragraph at a time.
  function summaryNodes(markup) {
    const nodes = [];
    if (typeof markup !== "string" || !markup.trim()) return nodes;
    const parsed = new DOMParser().parseFromString(markup, "text/html");
    for (const part of parsed.body.querySelectorAll("h2, h3, h4, p, li")) {
      const text = part.textContent.replace(/\s+/g, " ").trim();
      if (!text) continue;
      const heading = /^H\d$/.test(part.tagName);
      nodes.push(element("p", heading ? "quake-subhead" : part.tagName === "LI" ? "quake-point" : "", text.slice(0, 900)));
      if (nodes.length >= 16) break;
    }
    return nodes;
  }

  const SURVEY = "https://earthquake.usgs.gov/";
  const pageOf = (id) => `${SURVEY}earthquakes/eventpage/${encodeURIComponent(id)}`;
  const plain = (text) => String(text ?? "").replace(/[^A-Za-z0-9 .,'-]/g, "").trim().slice(0, 120);

  const PAGE_STYLES = `
    .quake-mag { display: inline-block; min-width: 2.2em; font-variant-numeric: tabular-nums; }
    .quake-hour { color: var(--red); }
    .quake-day { color: var(--peach); }
    .quake-week { color: var(--yellow); }
    .quake-old { color: var(--muted); }
    .quake-flag { margin-left: 0.2em; color: var(--blue); vertical-align: -0.1em; }
    .quake-flag.yellow { color: var(--yellow); }
    .quake-flag.orange { color: var(--peach); }
    .quake-flag.red { color: var(--red); }
    .quake-key { display: flex; flex-wrap: wrap; gap: 0.25rem 1rem; color: var(--muted); font-size: 0.85rem; }
    .quake-dot { display: inline-block; width: 0.62em; height: 0.62em; border-radius: 50%; background: currentColor; }
    .quake-alert.green .quake-dot { color: var(--green); }
    .quake-alert.yellow .quake-dot { color: var(--yellow); }
    .quake-alert.orange .quake-dot { color: var(--peach); }
    .quake-alert.red .quake-dot { color: var(--red); }
    .quake-key > span { color: var(--muted); white-space: nowrap; }
    .quake-key .quake-hour .quake-dot { color: var(--red); }
    .quake-key .quake-day .quake-dot { color: var(--peach); }
    .quake-key .quake-week .quake-dot { color: var(--yellow); }
    .quake-key .quake-old .quake-dot { color: var(--subtext0); }
    .quake-page-head { display: flex; align-items: center; gap: 1rem; }
    .quake-page-badge { flex: none; display: grid; place-items: center; width: 4.2rem; height: 4.2rem; border: 2px solid currentColor; border-radius: 50%; font-size: 1.6rem; font-weight: 500; font-variant-numeric: tabular-nums; }
    .quake-page-name { font-size: 1.3rem; font-weight: 500; }
    .quake-picture { display: block; width: 100%; max-width: 30rem; border-radius: 0.8rem; }
    .quake-point { margin: 0.3rem 0 0 1rem; }
    .quake-subhead { font-weight: 600; }
    .quake-more { color: var(--muted); font-size: 0.85rem; padding-top: 0.6rem; }
  `;

  // One earthquake in full. `seed` is what the row that was tapped knew of
  // it, shown if the Survey's fuller account cannot be had.
  function quakePage(seed, context) {
    const { load, ask, open, go, here } = context;
    return async (content, close) => {
      const [full, home, week, month] = await Promise.all([
        load("quake_detail", { quake_id: seed.id }).catch(() => null),
        whereAmI(context),
        quakesIn(load, "week").catch(() => []),
        quakesIn(load, "month").catch(() => []),
      ]);
      const more = full && typeof full === "object" && full.id === seed.id ? full : {};
      const quake = { ...seed, ...(Number.isFinite(more.lat) && Number.isFinite(more.lon) && Number.isFinite(more.time) ? tidy({ quakes: [more] })[0] : {}) };
      const [, , ageClass] = ageOf(quake);

      const head = element("div", "quake-page-head");
      const what = element("div");
      const kind = otherKind(quake) || (strength(quake.mag) ? `${strength(quake.mag)} earthquake` : "Earthquake");
      what.append(element("div", "quake-page-name", placeText(quake)), element("div", "muted", `${kind} · ${ago(quake.time)}`));
      head.append(element("div", `quake-page-badge ${ageClass}`, magText(quake)), what);

      const reports = Number(more.reports?.count ?? quake.felt);
      const errors = more.origin ?? {};
      const within = Number(errors.across);
      content.append(
        head,
        facts([
          ["Magnitude", quake.mag == null ? "Not yet worked out" : magText(quake)],
          ["Depth", depthText(quake.depth)],
          ["When", momentFormat.format(new Date(quake.time))],
          ["From you", home ? awayText(home, quake) : undefined],
          ["Strongest shaking", shakingText(more.shaking?.most ?? quake.mmi)],
          ["Felt", reports > 0 ? `${reports.toLocaleString()} ${reports === 1 ? "report" : "reports"}${shakingText(quake.cdi) ? `, up to ${shakingText(quake.cdi)}` : ""}` : undefined],
          ["Damage", alertNode(quake.alert)],
          ["Energy", energyText(quake.mag)],
        ])
      );

      // Notices others have put out about it: a tsunami warning, or its end.
      const notices = (Array.isArray(more.notices) ? more.notices : []).filter((notice) => notice && typeof notice.text === "string" && /^https:\/\//.test(notice.url ?? ""));
      // The Survey's own tsunami mark says only that there may be a notice,
      // and it is on many small earthquakes near a coast: it is passed on
      // for a strong one alone.
      const maybeWave = quake.tsunami && (quake.mag ?? 0) >= 6;
      if (notices.length || maybeWave) {
        const list = element("div");
        list.append(
          ...notices.slice(0, 4).map((notice) => {
            const main = element("span");
            main.append(icon("waves", "quake-flag"), ` ${notice.text.replace(/^\d+-/, "").slice(0, 200)}`);
            return listRow({ main, aside: "Open", onTap: () => open(notice.url) });
          })
        );
        if (!notices.length) {
          const main = element("span");
          main.append(icon("waves", "quake-flag"), " Under the sea or near it: there may be a tsunami notice. tsunami.gov has any that were issued");
          list.append(listRow({ main, aside: "Open", onTap: () => open("https://www.tsunami.gov/") }));
        }
        content.append(list);
      }

      const buttons = element("div", "button-row");
      if (here("quake-map")) {
        buttons.append(
          actionButton("Show on the map", () => {
            close();
            go(null, { widget: here("quake-map"), values: { quake: quake.id } });
          })
        );
      }
      buttons.append(
        actionButton("The Survey's page", () => open(pageOf(quake.id)), "button primary"),
        actionButton("Ask Clank about it", () =>
          ask(`Tell me about the magnitude ${magText(quake)} earthquake ${plain(quake.place)} on ${longDateFormat.format(new Date(quake.time))} (USGS event ${plain(quake.id)}). Was anyone hurt, and is that area known for earthquakes?`)
        )
      );
      content.append(buttons);

      const fault = more.fault ?? {};
      const rupture = more.rupture ?? {};
      const ground = more.ground ?? {};
      const groundWord = (level) => ({ green: "Little or none", yellow: "Some", orange: "A good deal", red: "Widespread" })[level];
      const science = facts([
        ["Fault", faultText(fault.rake)],
        ["Lasted", Number(fault.seconds) > 0 ? `About ${Math.round(Number(fault.seconds))} seconds` : undefined],
        ["Rupture", Number(rupture.length) > 0 ? `${Math.round(Number(rupture.length) * KM_TO_MILES)} mi long${Number(rupture.slip) > 0 ? `, slipping up to ${Math.round(Number(rupture.slip) * 3.281)} ft` : ""}` : undefined],
        ["Landslides", groundWord(ground.landslides)],
        ["Ground turning soft", groundWord(ground.liquefaction)],
        ["Located to within", within > 0 ? `${Math.max(1, Math.round(within * KM_TO_MILES))} mi` : undefined],
        ["Heard by", Number(more.stations) > 0 ? `${more.stations} stations` : undefined],
        ["Checked", quake.status === "reviewed" ? "By a seismologist" : quake.status === "automatic" ? "Not yet: worked out by computer" : undefined],
      ]);
      if (science.childElementCount) content.append(element("h3", "", "How it happened"), science);

      const picture = more.shaking?.picture;
      if (typeof picture === "string" && picture.startsWith(SURVEY)) {
        const image = element("img", "quake-picture");
        image.alt = "The Survey's map of how hard the ground shook";
        image.loading = "lazy";
        image.src = picture;
        content.append(element("h3", "", "How hard the ground shook"), image);
      }

      const words = summaryNodes(more.summary);
      if (words.length) content.append(element("h3", "", "What the Survey says"), ...words);

      // The others round it: aftershocks, or the swarm it is part of.
      const seen = new Set([quake.id]);
      const round = [...week, ...month]
        .filter((other) => !seen.has(other.id) && seen.add(other.id) && milesBetween(quake, other) <= 100)
        .sort((a, b) => b.time - a.time);
      if (round.length) {
        const list = element("div");
        list.append(...round.slice(0, 12).map((other) => quakeRow(other, () => openQuake(other, context))));
        content.append(element("h3", "", `Within 100 miles of it lately: ${round.length}`), list);
      }
    };
  }

  // The page's heading says how big; the page itself begins with where.
  const pageTitle = (quake) => (otherKind(quake) ? `${otherKind(quake)}, magnitude ${magText(quake)}` : `Magnitude ${magText(quake)} earthquake`);
  const openQuake = (quake, context) => context.detail(pageTitle(quake), quakePage(quake, context), { live: true });

  // Rows for a list, with a line saying how many were left off.
  function rowsOf(quakes, limit, context, aside, short = false) {
    const rows = element("div");
    rows.append(...quakes.slice(0, limit).map((quake) => quakeRow(quake, () => openQuake(quake, context), aside?.(quake), short)));
    if (quakes.length > limit) rows.append(element("div", "quake-more", `and ${(quakes.length - limit).toLocaleString()} more`));
    return rows;
  }

  // Leave off a tile the rows that its bottom edge would cut through, and
  // the line that counts what was left off if there is no room for it.
  function wholeRows(wrap, body) {
    const floor = body.getBoundingClientRect().bottom;
    if (!floor) return;
    for (const row of wrap.querySelectorAll(".list-row, .quake-more")) {
      row.hidden = false;
      row.hidden = row.getBoundingClientRect().bottom > floor + 1;
    }
  }

  // The ways a list can be put in order: [label, how, what goes at the right].
  const ORDERS = {
    latest: ["Latest", (a, b) => b.time - a.time],
    strongest: ["Strongest", (a, b) => (b.mag ?? -9) - (a.mag ?? -9) || b.time - a.time],
    deepest: ["Deepest", (a, b) => (b.depth ?? -9) - (a.depth ?? -9), (quake) => (quake.depth == null ? "" : `${Math.round(quake.depth * KM_TO_MILES)} mi deep`)],
  };
  // Nearest first, which needs to know where this display is.
  const nearestOrder = (home) => ["Nearest", (a, b) => milesBetween(home, a) - milesBetween(home, b), (quake) => awayText(home, quake)];

  // ---- The map ----

  // The map is of the whole world once across, with the Pacific in the middle
  // and the join down the Atlantic at 30 degrees west: most earthquakes are
  // round the Pacific's rim, and the usual join at the date line would cut it
  // in two. From top to bottom it wants every latitude that has earthquakes.
  const MIDDLE = 150;
  const [SOUTH, NORTH, LEAST_NORTH] = [-58, 73, 67];
  // The kit keeps this much of the box clear round what it is asked to show.
  const MAP_EDGE = 24;
  // How far up a map a latitude is drawn, and the latitude drawn that far up.
  const upMap = (latitude) => Math.log(Math.tan(Math.PI / 4 + radians(latitude) / 2));
  const latitudeAt = (up) => ((2 * Math.atan(Math.exp(up)) - Math.PI / 2) * 180) / Math.PI;

  // What to ask the map for so that a box of this shape holds the world
  // exactly once across. A box wider than the world is loses a little off
  // the top, where there is least, and then off both ends; a taller one
  // shows more of the poles.
  function worldFor(box) {
    const { clientWidth: width, clientHeight: height } = box;
    if (width < 4 * MAP_EDGE || height < 4 * MAP_EDGE) return [[SOUTH, MIDDLE - 170], [NORTH, MIDDLE + 170]];
    // With the world exactly filling the width, this much of the map's
    // height fits in the box, less the edges the kit keeps clear.
    const room = ((2 * Math.PI * height) / width) * (1 - (2 * MAP_EDGE) / height);
    let [south, north] = [upMap(SOUTH), upMap(NORTH)];
    const over = north - south - room;
    if (over > 0) {
      const offTop = Math.min(over, north - upMap(LEAST_NORTH));
      north -= offTop + (over - offTop) / 2;
      south += (over - offTop) / 2;
    }
    const inAcross = 180 * (1 - (2 * MAP_EDGE) / width);
    const round = (value) => Math.round(value * 100) / 100;
    return [[round(latitudeAt(south)), round(MIDDLE - inAcross)], [round(latitudeAt(north)), round(MIDDLE + inAcross)]];
  }

  registerWidget("quake-map", {
    name: "Earthquake map",
    description: "Every earthquake of a day, a week, a month or a year on a map of the world, over the lines where the plates meet. Fill the screen and tap one for its page.",
    accent: "var(--peach)",
    title: "Earthquakes",
    size: [8, 5],
    settings: [
      { key: "window", label: "Show", type: "select", default: "day", options: WINDOW_OPTIONS },
      { key: "plates", label: "Show where the plates meet", type: "toggle", default: true },
      PLACE_SETTING,
    ],
    styles: `
      .quake-map { display: flex; flex-direction: column; gap: 0.5rem; width: 100%; height: 100%; min-height: 0; }
      .quake-map-box { position: relative; flex: 1; min-width: 0; min-height: 0; }
      .quake-map.full { flex-direction: row; gap: 1.4rem; }
      .quake-map-side { flex: none; display: flex; flex-direction: column; gap: 1rem; width: min(26rem, 40%); min-height: 0; overflow-y: auto; scrollbar-width: none; }
      @media (orientation: portrait) {
        .quake-map.full { flex-direction: column; }
        .quake-map.full .quake-map-side { width: auto; max-height: 50%; }
      }
    ` + PAGE_STYLES,
    // The map stays between updates and only the earthquakes on it change.
    // Filling the screen it can be dragged and pinched, an earthquake answers
    // a tap, and the stretch of time and the smallest size shown can be picked.
    render(context) {
      const { body, settings, refresh, load, setTitle, notice, maximized, map, picked, pick, toast } = context;
      let which = WINDOWS[settings.window] && settings.window !== "significant" ? settings.window : "day";
      let floor = 0;
      let known = null;
      const wrap = element("div", maximized ? "quake-map full" : "quake-map");
      const box = element("div", "quake-map-box");
      const side = element("div", "quake-map-side");
      const under = element("div");
      wrap.append(box, maximized ? side : under);

      const draw = async () => {
        const [all, plates] = await Promise.all([quakesIn(load, which), settings.plates === false ? [] : plateLines(load)]);
        const shown = all.filter((quake) => (quake.mag ?? 0) >= floor);
        const strongest = [...shown].sort(ORDERS.strongest[1]);
        // The earthquake picked anywhere on this dashboard is marked out, and
        // the map goes to it: fetched by itself if it is not among these.
        const chosenId = picked("quake");
        let chosen = chosenId ? all.find((quake) => quake.id === chosenId) : null;
        if (chosenId && !chosen) {
          chosen = await load("quake_detail", { quake_id: chosenId })
            .then((found) => tidy({ quakes: [found] })[0])
            .catch(() => null);
        }
        setTitle(`Earthquakes: ${shown.length.toLocaleString()} in ${WINDOWS[which].say}`);
        // A strong one that was not there before is worth a glance.
        const strong = new Set(all.filter((quake) => (quake.mag ?? 0) >= 6).map((quake) => quake.id));
        if (known && [...strong].some((id) => !known.has(id))) notice();
        known = strong;

        const named = strongest.filter((quake) => (quake.mag ?? 0) >= 4.5).slice(0, maximized ? 6 : 1);
        const marks = marksOf(shown, { chosen, named, onTap: maximized ? (quake) => openQuake(quake, context) : undefined });
        // The box has to be on the page before its shape can be known.
        if (!body.contains(wrap)) body.replaceChildren(wrap);
        const node = map("world", { bounds: worldFor(box), lines: plates, marks, look: chosen && [chosen.lat, chosen.lon, 3], moves: maximized });
        if (!box.contains(node)) box.append(node);
        const oldest = which === "day" ? DAY : which === "week" ? 7 * DAY : Infinity;
        if (!maximized) {
          under.replaceChildren(ageKey(oldest));
        } else {
          const again = () => draw().catch((error) => toast(error.message));
          const parts = [];
          if (chosen) {
            const showing = element("div", "button-row");
            showing.append(element("strong", "", `Showing ${titleOf(chosen)}`), actionButton("Show them all", () => pick("quake", null)));
            parts.push(showing);
          }
          const least = WINDOWS[which].floor;
          const floors = [[0, `${least}+`], ...[4.5, 5.5, 6, 7].filter((value) => value > least).slice(0, 3).map((value) => [value, `${value}+`])];
          const top = strongest[0];
          parts.push(
            choice(WINDOW_CHOICES, which, (value) => {
              which = value;
              floor = 0;
              again();
            }),
            choice(floors, floor, (value) => {
              floor = value;
              again();
            }),
            facts([
              ["Earthquakes", shown.length.toLocaleString()],
              ["Strongest", top ? `M ${magText(top)}` : undefined],
              ["Latest", shown[0] ? ago(shown[0].time) : undefined],
              ["Magnitude 6 and up", String(shown.filter((quake) => (quake.mag ?? 0) >= 6).length)],
            ]),
            ageKey(oldest),
            shown.length ? rowsOf(shown, 150, context) : message(`Nothing of magnitude ${floor || least} or more in ${WINDOWS[which].say}`)
          );
          side.replaceChildren(...parts);
        }
      };
      // The world is fitted to the box's shape, so a box that changes shape
      // (the tablet turned, the layout edited) is fitted again.
      // Not until the box has settled, and the map has taken its new size.
      if (typeof ResizeObserver === "function") {
        let shape = "";
        let waiting = null;
        new ResizeObserver(() => {
          const now = `${box.clientWidth}x${box.clientHeight}`;
          if (!shape || shape === now) return void (shape = now);
          shape = now;
          clearTimeout(waiting);
          waiting = setTimeout(() => draw().catch(() => {}), 400);
        }).observe(box);
      }
      refresh(60, draw);
    },
  });

  // ---- Lists ----

  registerWidget("quake-list", {
    name: "Earthquake list",
    description: "The latest earthquakes, the strongest, or the ones the Survey calls significant. Tap one for its page.",
    accent: "var(--peach)",
    title: "Latest earthquakes",
    size: [4, 4],
    settings: [
      { key: "window", label: "Show", type: "select", default: "day", options: [...WINDOW_OPTIONS, ["significant", "The significant ones of the past month"]] },
      { key: "order", label: "In order of", type: "select", default: "latest", options: [["latest", "Time, the latest first"], ["strongest", "Size, the strongest first"]] },
      { key: "floor", label: "Smallest magnitude to list", type: "number", default: 0 },
      { key: "count", label: "Rows", type: "number", default: 8 },
      PLACE_SETTING,
    ],
    styles: `
      .quake-list { display: flex; flex-direction: column; gap: 0.8rem; }
      /* On a tile each earthquake keeps to one line, and a row that would be
         cut by the tile's bottom edge is left off: the whole list is a tap away. */
      .quake-list.quake-list-short { height: 100%; overflow: hidden; }
      .quake-list.quake-list-short .list-row .grow { display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    ` + PAGE_STYLES,
    render(context) {
      const { body, settings, refresh, load, maximized, picked, toast } = context;
      let which = WINDOWS[settings.window] ? settings.window : "day";
      let order = ORDERS[settings.order] ? settings.order : "latest";
      const draw = async () => {
        const [quakes, home] = await Promise.all([quakesIn(load, which), maximized ? whereAmI(context) : null]);
        const floor = Number(settings.floor) || 0;
        const orders = { ...ORDERS, ...(home ? { nearest: nearestOrder(home) } : {}) };
        const [, how, aside] = orders[order] ?? orders.latest;
        const listed = quakes.filter((quake) => (quake.mag ?? 0) >= floor).sort(how);
        const wrap = element("div", maximized ? "quake-list" : "quake-list quake-list-short");
        if (maximized) {
          const again = () => draw().catch((error) => toast(error.message));
          const windows = settings.window === "significant" ? [["significant", "Significant"], ...WINDOW_CHOICES] : WINDOW_CHOICES;
          wrap.append(
            choice(windows, which, (value) => {
              which = value;
              again();
            }),
            choice(Object.entries(orders).map(([key, [label]]) => [key, label]), order, (value) => {
              order = value;
              again();
            })
          );
        }
        if (!listed.length) {
          wrap.append(message(`No earthquakes to list from ${WINDOWS[which].say}`));
        } else {
          const rows = rowsOf(listed, maximized ? 200 : Number(settings.count) || 8, context, aside, !maximized);
          const chosen = picked("quake");
          listed.slice(0, rows.children.length).forEach((quake, at) => rows.children[at].classList.toggle("picked", quake.id === chosen));
          wrap.append(rows);
        }
        body.replaceChildren(wrap);
        if (!maximized) wholeRows(wrap, body);
      };
      // A tile that changes shape (the tablet turned, the layout edited) is
      // fitted again.
      if (!maximized && typeof ResizeObserver === "function") {
        let height = 0;
        new ResizeObserver(() => {
          if (Math.abs(body.clientHeight - height) < 2) return;
          height = body.clientHeight;
          const wrap = body.querySelector(".quake-list.quake-list-short");
          if (wrap) wholeRows(wrap, body);
        }).observe(body);
      }
      refresh(60, draw);
    },
  });

  // ---- The strongest ----

  const oneDecimal = { minimumFractionDigits: 1, maximumFractionDigits: 1 };

  registerWidget("quake-strongest", {
    name: "Strongest earthquake",
    description: "The strongest earthquake of the past day, week, month or year: how big, where and how long ago. Fill the screen for the ones behind it.",
    accent: "var(--peach)",
    title: "Strongest",
    size: [4, 3],
    settings: [{ key: "window", label: "Of", type: "select", default: "day", options: WINDOW_OPTIONS }, PLACE_SETTING],
    styles: `
      /* A tablet may draw text larger than asked (its own text size setting),
         so a tile's lines add up to well under its height, none of them may
         be squeezed by another, and each is cut with "…" before it wraps. */
      .quake-top { display: flex; flex-direction: column; justify-content: center; gap: 0.1em; width: 100%; height: 100%; min-height: 0; overflow: hidden; }
      .quake-top > * { flex: none; min-width: 0; }
      .quake-top-figure { font-size: min(36cqh, 20cqw); font-weight: 300; line-height: 1; white-space: nowrap; }
      .quake-top-figure small { margin-left: 0.3em; color: var(--muted); font-size: max(0.85rem, 0.26em); font-weight: 400; }
      .quake-top-place { font-size: max(0.9rem, min(11cqh, 5.2cqw)); line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .quake-top-meta { color: var(--muted); font-size: max(0.85rem, min(8.5cqh, 4.2cqw)); line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      @container (max-height: 7.5rem) { .quake-top:not(.full) .quake-top-meta { display: none; } }
      @container (max-height: 5rem) { .quake-top:not(.full) .quake-top-place { display: none; } }
      .quake-top.full { justify-content: flex-start; gap: 1.1rem; overflow-y: auto; scrollbar-width: none; }
      .quake-top.full .quake-top-place, .quake-top.full .quake-top-meta { white-space: normal; }
      .quake-top-hero { display: flex; flex-direction: column; gap: 0.3rem; padding: 1.1rem 1.3rem; border: 1px solid var(--line); border-radius: 1rem; background: var(--bg); color: inherit; font: inherit; text-align: left; cursor: pointer; }
      .quake-top-hero:active { transform: scale(0.99); }
      .quake-top.full .quake-top-figure { font-size: min(14cqh, 12cqw); }
      .quake-top.full .quake-top-place { font-size: 1.3rem; }
      .quake-top.full .quake-top-meta { font-size: 0.95rem; }
      .quake-top.full h3 { margin: 0.3rem 0 -0.5rem; }
    ` + PAGE_STYLES,
    render(context) {
      const { body, settings, refresh, load, setTitle, notice, maximized, number, toast } = context;
      let which = WINDOWS[settings.window] && settings.window !== "significant" ? settings.window : "day";
      let last = null;
      const draw = async () => {
        const ranked = (await quakesIn(load, which)).filter((quake) => quake.mag != null).sort(ORDERS.strongest[1]);
        const top = ranked[0];
        setTitle(`Strongest in ${WINDOWS[which].say}`);
        const wrap = element("div", maximized ? "quake-top full" : "quake-top");
        if (maximized) {
          wrap.append(
            choice(WINDOW_CHOICES, which, (value) => {
              which = value;
              last = null;
              draw().catch((error) => toast(error.message));
            })
          );
        }
        if (!top) {
          wrap.append(message(`No earthquakes of magnitude ${WINDOWS[which].floor} or more in ${WINDOWS[which].say}`));
          return body.replaceChildren(wrap);
        }
        // A new strongest is worth a glance.
        if (last && last !== top.id) notice();
        last = top.id;
        const figure = element("div", `quake-top-figure ${ageOf(top)[2]}`);
        figure.append(number("magnitude", top.mag, { format: oneDecimal }), element("small", "", "magnitude"));
        const meta = element("div", "quake-top-meta");
        meta.append([ago(top.time), top.depth == null ? "" : `${Math.round(top.depth * KM_TO_MILES)} mi deep`, strength(top.mag)].filter(Boolean).join(" · "));
        if (top.alert && top.alert !== "green" && ALERTS[top.alert]) meta.append(" ", icon("triangle-alert", `quake-flag ${top.alert}`));
        const parts = [figure, element("div", "quake-top-place", placeText(top)), meta];
        if (!maximized) {
          wrap.append(...parts);
        } else {
          const hero = element("button", "quake-top-hero");
          hero.type = "button";
          hero.addEventListener("click", () => openQuake(top, context));
          hero.append(...parts);
          // How many there were of each size up, leaving out sizes with none.
          const sizes = [5, 6, 7, 8]
            .filter((value) => value > WINDOWS[which].floor)
            .map((value) => [`Magnitude ${value} and up`, ranked.filter((quake) => quake.mag >= value).length])
            .filter(([, count]) => count > 0);
          wrap.append(
            hero,
            facts([[`Magnitude ${WINDOWS[which].floor} and up`, ranked.length.toLocaleString()], ...sizes.map(([label, count]) => [label, String(count)])]),
            element("h3", "", `The strongest of ${WINDOWS[which].say}`),
            rowsOf(ranked, 25, context)
          );
        }
        body.replaceChildren(wrap);
      };
      refresh(60, draw);
    },
  });

  // ---- How busy ----

  // The start of each of the last `count` periods of `days` days, the last
  // ending at the coming midnight by this display's clock, in milliseconds.
  function periods(count, days) {
    const now = new Date();
    return Array.from({ length: count }, (unused, at) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1 - (count - at) * days).getTime());
  }
  // How many of the earthquakes fell in each period.
  function tally(quakes, starts) {
    const counts = starts.map(() => 0);
    for (const quake of quakes) {
      let at = starts.length - 1;
      while (at >= 0 && quake.time < starts[at]) at -= 1;
      if (at >= 0) counts[at] += 1;
    }
    return counts;
  }

  // Each way of counting: a source, the periods it is cut into, the sizes
  // to break it down by.
  const COUNTS = {
    month: { window: "month", label: "Month, by day", count: 30, days: 1, each: "a day", floor: 4.5, classes: [[4.5, 5], [5, 6], [6, 7], [7, 11]] },
    year: { window: "year", label: "Year, by week", count: 52, days: 7, each: "a week", floor: 6, classes: [[6, 6.5], [6.5, 7], [7, 8], [8, 11]] },
  };
  const classLabel = ([from, to]) => (to > 10 ? `Magnitude ${from} and up` : `Magnitude ${from} to ${(to - 0.1).toFixed(1)}`);

  registerWidget("quake-activity", {
    name: "Earthquake activity",
    description: "How many earthquakes of magnitude 4.5 and up the past day has had, against what is usual. Fill the screen for the month day by day and the year week by week.",
    accent: "var(--peach)",
    title: "How busy",
    size: [4, 3],
    settings: [PLACE_SETTING],
    styles: `
      .quake-busy { display: flex; flex-direction: column; width: 100%; height: 100%; min-height: 0; overflow: hidden; }
      .quake-busy-figure { flex: none; font-size: min(30cqh, 18cqw); font-weight: 300; line-height: 1.05; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .quake-busy-what { flex: none; color: var(--muted); font-size: max(0.85rem, min(9cqh, 4.4cqw)); line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .quake-busy-under { flex: none; color: var(--muted); font-size: max(0.85rem, min(9cqh, 4.4cqw)); line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .quake-busy-under strong { color: var(--text); font-weight: 600; }
      .quake-busy .sparkline { flex: 1; min-height: 14cqh; margin-top: 4cqh; color: var(--accent); }
      @container (max-height: 8rem) { .quake-busy:not(.full) .sparkline { display: none; } }
      .quake-busy.full .sparkline { display: none; }
      .quake-busy.full { gap: 1rem; overflow-y: auto; scrollbar-width: none; }
      .quake-busy .kit-chart { flex: none; height: min(42cqh, 22rem); min-height: 12rem; }
      .quake-busy.full h3 { margin: 0.3rem 0 -0.5rem; }
    ` + PAGE_STYLES,
    render(context) {
      const { body, refresh, load, detail, maximized, number, chart, toast } = context;
      let view = "month";
      const draw = async () => {
        const wrap = element("div", maximized ? "quake-busy full" : "quake-busy");
        if (!maximized) {
          // The glance: the past 24 hours against a usual day of this month.
          const month = (await quakesIn(load, "month")).filter((quake) => (quake.mag ?? 0) >= 4.5);
          const today = month.filter((quake) => Date.now() - quake.time < DAY).length;
          const starts = periods(30, 1);
          const perDay = tally(month, starts);
          // Today is not over, so it is left out of what is usual.
          const usual = perDay.slice(0, -1).reduce((sum, value) => sum + value, 0) / (perDay.length - 1);
          const figure = element("div", "quake-busy-figure");
          figure.append(number("today", today));
          const under = element("div", "quake-busy-under");
          // Too few to say what is usual of (a source just begun) is not judged.
          const against = usual < 3 ? "About usual" : today > usual * 1.5 ? "Busier than usual" : today < usual * 0.5 ? "Quieter than usual" : "About usual";
          under.append(element("strong", "", against), `: ${Math.round(usual)} a day`);
          wrap.append(figure, element("div", "quake-busy-what", "4.5 and up, past day"), under, sparkline(perDay.slice(0, -1), { baseline: usual }));
          return body.replaceChildren(wrap);
        }
        const { window, count, days, each, floor, classes } = COUNTS[view];
        const quakes = (await quakesIn(load, window)).filter((quake) => (quake.mag ?? 0) >= floor);
        const starts = periods(count, days);
        const counts = tally(quakes, starts);
        const within = quakes.filter((quake) => quake.time >= starts[0]);
        const whole = counts.slice(0, -1);
        const usual = whole.reduce((sum, value) => sum + value, 0) / whole.length;
        const most = Math.max(...counts);
        const busiest = starts[counts.indexOf(most)];
        const top = [...within].sort(ORDERS.strongest[1])[0];
        const sizes = element("div");
        sizes.append(
          ...classes.map((range) => {
            const members = within.filter((quake) => quake.mag >= range[0] && quake.mag < range[1]);
            return listRow({
              figure: String(members.length),
              main: classLabel(range),
              aside: members.length ? "See them" : "",
              onTap: members.length ? () => detail(`${classLabel(range)}, ${WINDOWS[window].say}`, (content) => content.append(rowsOf(members, 200, context))) : undefined,
            });
          })
        );
        wrap.append(
          choice(Object.entries(COUNTS).map(([key, { label }]) => [key, label]), view, (value) => {
            view = value;
            draw().catch((error) => toast(error.message));
          }),
          chart(`count-${view}`, {
            x: starts.map((start) => start / 1000),
            axes: true,
            every: days * 86400,
            window: [starts[0] / 1000, starts.at(-1) / 1000 + days * 86400],
            measure: `Earthquakes ${each}, magnitude ${floor} and up`,
            range: [0, null],
            series: [{ label: "Earthquakes", bars: true, values: counts, colour: "peach", fill: true }],
          }),
          facts([
            ["In all", within.length.toLocaleString()],
            [`Usual ${each.replace("a ", "")}`, usual.toFixed(usual < 10 ? 1 : 0)],
            [`Busiest ${each.replace("a ", "")}`, most ? `${most}, ${days === 1 ? "on" : "week of"} ${dateFormat.format(new Date(busiest))}` : undefined],
            ["Strongest", top ? `M ${magText(top)}, ${ago(top.time)}` : undefined],
          ]),
          element("h3", "", "By size"),
          sizes
        );
        body.replaceChildren(wrap);
      };
      refresh(300, draw);
    },
  });

  // ---- Near this display ----

  const NEAR_MILES = 500;
  const RINGS = [100, 250, NEAR_MILES];

  registerWidget("quake-near", {
    name: "Earthquakes near you",
    description: "Earthquakes within 500 miles of where this device is, small ones included, over the past year. Fill the screen for a map of them.",
    accent: "var(--teal)",
    title: "Near you",
    size: [4, 2],
    settings: [PLACE_SETTING, { key: "source", label: "Earthquakes from", type: "source", kind: "earthquakes_near", default: "quakes_near" }],
    styles: `
      .quake-near { display: flex; flex-direction: column; justify-content: center; gap: 0.1em; width: 100%; height: 100%; min-height: 0; overflow: hidden; }
      .quake-near > * { flex: none; min-width: 0; }
      .quake-near-figure { font-size: min(38cqh, 14cqw); font-weight: 300; line-height: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .quake-near-figure small { margin-left: 0.3em; color: var(--muted); font-size: max(0.85rem, 0.3em); font-weight: 400; }
      .quake-near-line { color: var(--muted); font-size: max(0.85rem, min(15cqh, 4.2cqw)); line-height: 1.25; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      @container (max-height: 3.6rem) { .quake-near:not(.full) .quake-near-line { display: none; } }
      .quake-near-line strong { color: var(--text); font-weight: 600; }
      .quake-near.full { flex-direction: row; justify-content: flex-start; gap: 1.4rem; }
      .quake-near-box { position: relative; flex: 1; min-width: 0; min-height: 0; }
      .quake-near-side { flex: none; display: flex; flex-direction: column; gap: 1rem; width: min(26rem, 42%); min-height: 0; overflow-y: auto; scrollbar-width: none; }
      @media (orientation: portrait) {
        .quake-near.full { flex-direction: column; }
        .quake-near.full .quake-near-side { width: auto; max-height: 50%; }
      }
    ` + PAGE_STYLES,
    render(context) {
      const { body, settings, refresh, load, maximized, map, number, toast } = context;
      let order = "latest";
      let span = "year";
      const SPANS = { month: [30 * DAY, "Month", "the past month"], year: [365 * DAY, "Year", "the past year"] };
      const wrap = element("div", maximized ? "quake-near full" : "quake-near");
      const box = element("div", "quake-near-box");
      const side = element("div", "quake-near-side");
      if (maximized) wrap.append(box, side);
      const draw = async () => {
        const home = await whereAmI(context);
        const all = tidy(await load(settings.source || "quakes_near", { ...(home?.sent ?? {}), quake_since: yearBack() }));
        // The source asks for a little more than 500 miles, to the kilometre.
        const near = home ? all.filter((quake) => milesBetween(home, quake) <= NEAR_MILES) : all;
        const month = near.filter((quake) => Date.now() - quake.time < 30 * DAY);
        if (!maximized) {
          const latest = near[0];
          const figure = element("div", "quake-near-figure");
          figure.append(number("month", month.length), element("small", "", `within ${NEAR_MILES} miles this month`));
          const line = element("div", "quake-near-line");
          if (latest) {
            line.append("Latest: ", element("strong", "", `M ${magText(latest)}`), ` ${[home ? awayText(home, latest) : placeText(latest), ago(latest.time)].join(", ")}`);
          } else {
            line.append("None of magnitude 1 or more in the past year");
          }
          wrap.replaceChildren(figure, line);
          if (!body.contains(wrap)) body.replaceChildren(wrap);
          return;
        }
        const [length, , say] = SPANS[span];
        const shown = near.filter((quake) => Date.now() - quake.time < length);
        const orders = { latest: ORDERS.latest, ...(home ? { nearest: nearestOrder(home) } : {}), strongest: ORDERS.strongest };
        const [, how] = orders[order] ?? orders.latest;
        const aside = (quake) => (order === "latest" || !home ? ago(quake.time) : awayText(home, quake));
        const listed = [...shown].sort(how);
        const nearest = home ? [...shown].sort(nearestOrder(home)[1])[0] : null;
        const strongest = [...shown].sort(ORDERS.strongest[1])[0];
        const again = () => draw().catch((error) => toast(error.message));

        const lines = home ? RINGS.map((miles) => ({ points: mapRing(home.lat, home.lon, miles), colour: "teal", width: 1.5, opacity: miles === NEAR_MILES ? 0.7 : 0.35 })) : [];
        const marks = marksOf(shown, { named: strongest ? [strongest] : [], onTap: (quake) => openQuake(quake, context) });
        if (home) marks.push({ id: "home", lat: home.lat, lon: home.lon, shape: "square", colour: "teal", size: 0.8, label: "You" });
        const reach = NEAR_MILES / 69 + 0.4;
        const bounds = home ? [[home.lat - reach, home.lon - reach / Math.cos(radians(home.lat))], [home.lat + reach, home.lon + reach / Math.cos(radians(home.lat))]] : undefined;
        const node = map("near", { bounds, lines, marks, moves: true });
        if (!box.contains(node)) box.append(node);
        side.replaceChildren(
          choice(Object.entries(SPANS).map(([key, [, label]]) => [key, label]), span, (value) => {
            span = value;
            again();
          }),
          choice(Object.entries(orders).map(([key, [label]]) => [key, label]), order, (value) => {
            order = value;
            again();
          }),
          facts([
            [`Within ${NEAR_MILES} miles`, shown.length.toLocaleString()],
            ["Nearest", nearest ? `${milesText(milesBetween(home, nearest))}, M ${magText(nearest)}` : undefined],
            ["Strongest", strongest ? `M ${magText(strongest)}, ${home ? awayText(home, strongest) : ago(strongest.time)}` : undefined],
            ["Latest", shown[0] ? ago(shown[0].time) : undefined],
          ]),
          ageKey(length),
          element("div", "muted", `Rings at ${RINGS.join(", ")} miles. Small earthquakes are only heard where there are instruments, which is mostly in the United States.`),
          shown.length ? rowsOf(listed, 200, context, aside) : message(`None of magnitude 1 or more within ${NEAR_MILES} miles in ${say}`)
        );
        if (!body.contains(wrap)) body.replaceChildren(wrap);
      };
      refresh(900, draw);
    },
  });
}
