"use strict";
// Boats on Pittsburgh's rivers, from a source of kind "vessels" (AIS Stream,
// through the ais_stream provider): a map of one river, the Allegheny, the
// Monongahela or the Ohio, with every boat reporting on it, and a list of
// them. Each boat is put on the river whose course it is nearest. With either
// filling the screen, a tap on a boat opens its page, which stays live.
//
// Few receivers hear these rivers, so two things fill the picture in. A boat
// stays where it was last heard for as long as the source keeps it, drawn
// quiet once that is a while ago. And a source of kind "lockages" (the Corps
// of Engineers' lock records, through the lock_queue provider) adds every tow
// a lock keeper logged that no receiver heard, placed at that lock.
{
  // Pittsburgh's three rivers, near enough to place boats against them. Each
  // has its course upstream from the Point, as [latitude, longitude]; its
  // towns and locks; and `up`, the compass bearing that is roughly upriver.
  const RIVERS = {
    allegheny: {
      label: "Allegheny River",
      up: 40,
      townSide: "left",
      lockSide: "right",
      path: [
        [40.4418, -80.0118], [40.4475, -79.995], [40.462, -79.975], [40.474, -79.961], [40.483, -79.935],
        [40.4878, -79.918], [40.497, -79.893], [40.512, -79.865], [40.522, -79.843], [40.536, -79.814],
        [40.56, -79.785], [40.585, -79.765], [40.6, -79.755], [40.615, -79.718], [40.645, -79.7],
        [40.674, -79.683], [40.683, -79.666], [40.7, -79.62], [40.72, -79.575], [40.745, -79.55],
        [40.77, -79.533], [40.795, -79.525], [40.82, -79.53], [40.86, -79.52], [40.9, -79.48],
        [40.92, -79.47], [40.95, -79.5], [40.96, -79.52], [40.975, -79.57], [40.985, -79.615],
      ],
      towns: [
        ["Pittsburgh", 40.4418, -80.0118], ["Oakmont", 40.522, -79.843], ["Tarentum", 40.6, -79.755],
        ["Freeport", 40.674, -79.683], ["Ford City", 40.77, -79.533], ["Kittanning", 40.82, -79.53],
        ["East Brady", 40.985, -79.615],
      ],
      locks: [
        ["Lock 2", 40.4878, -79.918], ["Lock 3", 40.536, -79.814], ["Lock 4", 40.615, -79.718],
        ["Lock 5", 40.683, -79.666], ["Lock 6", 40.72, -79.575], ["Lock 7", 40.82, -79.53],
        ["Lock 8", 40.92, -79.47], ["Lock 9", 40.96, -79.52],
      ],
    },
    monongahela: {
      label: "Monongahela River",
      up: 170,
      townSide: "left",
      lockSide: "right",
      path: [
        [40.4418, -80.0118], [40.4345, -79.998], [40.43, -79.966], [40.412, -79.945], [40.405, -79.915],
        [40.397, -79.88], [40.394, -79.858], [40.37, -79.86], [40.352, -79.865], [40.31, -79.88],
        [40.27, -79.889], [40.235, -79.905], [40.2, -79.925], [40.165, -79.905], [40.147, -79.902],
        [40.125, -79.866], [40.1, -79.84], [40.06, -79.865], [40.023, -79.888], [39.99, -79.94],
        [39.978, -79.958], [39.947, -80.0], [39.9, -79.98], [39.86, -79.95], [39.825, -79.924],
        [39.78, -79.91], [39.737, -79.902], [39.72, -79.91],
      ],
      towns: [
        ["Pittsburgh", 40.4418, -80.0118], ["Homestead", 40.405, -79.915], ["McKeesport", 40.352, -79.865],
        ["Elizabeth", 40.27, -79.889], ["Monongahela", 40.2, -79.925], ["Belle Vernon", 40.125, -79.866],
        ["Brownsville", 40.023, -79.888], ["Rices Landing", 39.947, -80.0], ["Point Marion", 39.737, -79.902],
      ],
      locks: [
        ["Braddock", 40.394, -79.858], ["Lock 3", 40.27, -79.889], ["Charleroi", 40.147, -79.902],
        ["Maxwell", 39.978, -79.958], ["Grays Landing", 39.825, -79.924], ["Point Marion", 39.737, -79.902],
      ],
    },
    ohio: {
      label: "Ohio River",
      up: 125,
      townSide: "right",
      lockSide: "left",
      path: [
        [40.4418, -80.0118], [40.448, -80.025], [40.462, -80.045], [40.475, -80.065], [40.505, -80.088],
        [40.525, -80.15], [40.535, -80.18], [40.549, -80.205], [40.575, -80.225], [40.6, -80.24],
        [40.62, -80.255], [40.66, -80.285], [40.69, -80.31], [40.67, -80.35], [40.648, -80.385],
        [40.632, -80.446], [40.638, -80.519], [40.618, -80.577],
      ],
      towns: [
        ["Pittsburgh", 40.4418, -80.0118, "below"], ["Sewickley", 40.535, -80.18],
        ["Ambridge", 40.59, -80.232], ["Aliquippa", 40.62, -80.255], ["Beaver", 40.69, -80.31, "above"],
        ["Midland", 40.632, -80.446, "below"], ["East Liverpool", 40.618, -80.577, "below"],
      ],
      locks: [["Emsworth", 40.505, -80.088], ["Dashields", 40.549, -80.205], ["Montgomery", 40.648, -80.385, "above"]],
    },
  };
  // The Corps' code for each lock above, in the same order.
  const LOCK_CODES = {
    allegheny: ["AG42", "AG43", "AG44", "AG45", "AG46", "AG47", "AG48", "AG49"],
    monongahela: ["MN22", "MN23", "MN24", "MN25", "MN26", "MN28"],
    ohio: ["OH01", "OH02", "OH03"],
  };
  const LOCKS = {};
  for (const [key, codes] of Object.entries(LOCK_CODES)) {
    codes.forEach((code, index) => {
      const [name, lat, lon] = RIVERS[key].locks[index];
      LOCKS[code] = { name, lat, lon, river: key };
    });
  }
  // A boat last heard longer ago than this is drawn quiet: it may have moved.
  const QUIET_SECONDS = 30 * 60;
  // A tow nobody hears stays at the lock it went through for this long.
  const LOCK_SECONDS = 4 * 3600;
  const RIVER_OPTIONS =[["all", "All three rivers"], ...Object.entries(RIVERS).map(([key, river]) => [key, river.label])];
  // A degree of longitude is this much shorter than one of latitude here.
  const SQUEEZE = Math.cos((40.4 * Math.PI) / 180);
  // Below this speed, in knots, a boat counts as stopped.
  const STOPPED_KN = 0.5;

  // Miles between two points, near enough for "near Oakmont".
  const miles = (lat1, lon1, lat2, lon2) => Math.hypot((lat1 - lat2) * 69, (lon1 - lon2) * 69 * SQUEEZE);
  // Miles from a point to the nearest part of a river's course.
  const milesFromRiver = (lat, lon, river) => {
    let best = Infinity;
    const at = (a) => ({ x: a[1] * SQUEEZE * 69, y: a[0] * 69 });
    const p = at([lat, lon]);
    for (let i = 1; i < river.path.length; i++) {
      const a = at(river.path[i - 1]);
      const b = at(river.path[i]);
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
    }
    return best;
  };
  const riverOf = (boat) => {
    let best = null;
    for (const [key, river] of Object.entries(RIVERS)) {
      const distance = milesFromRiver(boat.lat, boat.lon, river);
      if (!best || distance < best.distance) best = { key, distance };
    }
    return best.key;
  };
  const nearestTown = (boat) => {
    const river = RIVERS[boat.river] || RIVERS.allegheny;
    let best = null;
    for (const [name, lat, lon] of [...river.towns, ...river.locks]) {
      const distance = miles(boat.lat, boat.lon, lat, lon);
      if (!best || distance < best.distance) best = { name, distance };
    }
    return best.distance < 0.6 ? `at ${best.name}` : `${best.distance.toFixed(1)} mi from ${best.name}`;
  };

  const moving = (boat) => typeof boat.speed === "number" && boat.speed >= STOPPED_KN;
  const nameOf = (boat) => boat.name || `MMSI ${boat.mmsi}`;
  const kindOf = (boat) => boat.kind || (boat.class === "B" ? "Small craft" : "Vessel");
  const compass = (degrees) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(degrees / 45) % 8];
  const ago = (seconds) => {
    const passed = Math.max(0, Date.now() / 1000 - seconds);
    if (passed < 60) return "just now";
    if (passed < 3600) return `${Math.round(passed / 60)} min ago`;
    return `${Math.round(passed / 3600)} h ago`;
  };
  // What the lock keeper last logged of a boat known only from a lock.
  const atLock = (boat) => (boat.seenAtLock ? boat.lock.state : "");
  const quiet = (boat) => atLock(boat) === "passed" || (!boat.seenAtLock && Date.now() / 1000 - boat.last_heard > QUIET_SECONDS);
  const doing = (boat) => {
    if (atLock(boat)) return { waiting: "Waiting for the lock", locking: "Locking through", passed: "Went through the lock" }[atLock(boat)];
    return boat.status && boat.status !== "Under way" ? boat.status : moving(boat) ? "Under way" : "Stopped";
  };
  const bound = (passage) => (passage.direction === "up" ? "upriver" : passage.direction === "down" ? "downriver" : "");
  // A course within 90 degrees of the river's upriver bearing is heading up.
  const direction = (boat) => {
    if (boat.seenAtLock) return bound(boat.lock);
    if (!moving(boat) || typeof boat.course !== "number") return "";
    const up = (RIVERS[boat.river] || RIVERS.allegheny).up;
    const off = Math.abs(((boat.course - up + 540) % 360) - 180);
    return off < 90 ? "upriver" : "downriver";
  };

  // Miles from the Point, where the three rivers meet: the further, the further upriver.
  const fromPoint = (boat) => miles(boat.lat, boat.lon, 40.4418, -80.0118);

  const riverKey = (settings) => (settings.river === "all" || RIVERS[settings.river] ? settings.river : "allegheny");

  // The boats on the widget's river: each boat the source has heard is put on
  // whichever river's course it is nearest. Then the lock records: a boat
  // already heard is given its last passage, and one never heard is put at
  // the lock it was last logged at, if that was lately or it is there still.
  async function boatsOf(load, settings) {
    const data = await load(settings.source || "river_boats");
    if (!Array.isArray(data?.vessels)) throw new Error("No boat data yet");
    const key = riverKey(settings);
    const heard = data.vessels.map((boat) => ({ ...boat, river: riverOf(boat) }));
    // The lock records are an extra: without them the boats heard still show.
    const logged = await load(settings.locks || "river_locks").catch(() => null);
    const passages = Array.isArray(logged?.passages) ? logged.passages : [];
    const seen = new Set();
    const waiting = {};
    const now = Date.now() / 1000;
    for (const passage of passages) {
      const lock = LOCKS[passage.lock];
      const id = passage.mmsi ?? passage.name;
      // The list is newest first, so the first passage of a boat is its last.
      if (!lock || !id || seen.has(id)) continue;
      seen.add(id);
      const known = heard.find((boat) => boat.mmsi === passage.mmsi);
      if (known) {
        known.lock = passage;
        continue;
      }
      const when = passage.ended ?? passage.started ?? passage.arrived;
      if (passage.state === "passed" && now - when > LOCK_SECONDS) continue;
      // Several at one lock are set a little apart, so each can be tapped.
      const place = (waiting[passage.lock] = (waiting[passage.lock] ?? -1) + 1);
      heard.push({
        mmsi: id,
        name: passage.name,
        kind: "Towboat",
        lat: lock.lat + place * 0.004,
        lon: lock.lon,
        river: lock.river,
        last_heard: when,
        lock: passage,
        seenAtLock: true,
      });
    }
    if (!heard.length && data.problem) throw new Error(data.problem);
    const boats = heard.filter((boat) => key === "all" || boat.river === key);
    return { boats, data };
  }

  const RIVER_SETTING = { key: "river", label: "River", type: "select", default: "allegheny", options: RIVER_OPTIONS };
  const LOCKS_SETTING = { key: "locks", label: "Lock records from", type: "source", kind: "lockages", default: "river_locks" };

  const PAGE_STYLES = `
    .boat-page-head { display: flex; align-items: center; gap: 1rem; }
    .boat-page-badge { flex: none; display: grid; place-items: center; width: 3.4rem; height: 3.4rem; border: 1px solid var(--line); border-radius: 50%; color: var(--accent); font-size: 1.6rem; }
    .boat-page-name { font-size: 1.3rem; font-weight: 500; }
  `;

  // One boat in full, found again by its MMSI each time new data arrives.
  function boatPage(mmsi, { load, settings, number, ask, open, go, here }) {
    return async (content, close) => {
      const { boats } = await boatsOf(load, settings);
      const boat = boats.find((other) => other.mmsi === mmsi);
      const passage = boat?.lock;
      if (!boat) throw new Error("That boat has stopped reporting or left the river.");
      const head = element("div", "boat-page-head");
      const badge = element("div", "boat-page-badge");
      badge.append(icon(boat.kind === "Sailboat" ? "sailboat" : moving(boat) || atLock(boat) === "passed" ? "ship" : "anchor"));
      const what = element("div");
      what.append(element("div", "boat-page-name", nameOf(boat)), element("div", "muted", `${kindOf(boat)} · ${nearestTown(boat)}`));
      head.append(badge, what);
      const feet = (metres) => `${Math.round(metres * 3.281)} ft`;
      content.append(
        head,
        facts([
          ["Doing", [doing(boat), direction(boat)].filter(Boolean).join(", ")],
          ["Speed", typeof boat.speed === "number" ? number(`boat:${mmsi}:speed`, Math.round(boat.speed * 10) / 10, { suffix: " kn" }) : undefined],
          ["Course", moving(boat) && typeof boat.course === "number" ? `${Math.round(boat.course)}° ${compass(boat.course)}` : undefined],
          ["Length", boat.length ? feet(boat.length) : undefined],
          ["Beam", boat.beam ? feet(boat.beam) : undefined],
          ["Bound for", boat.destination || undefined],
          ["Barges", passage && typeof passage.barges === "number" ? String(passage.barges) : undefined],
          ["Last lock", passage ? [LOCKS[passage.lock]?.name, bound(passage), ago(passage.ended ?? passage.started ?? passage.arrived)].filter(Boolean).join(", ") : undefined],
          [boat.seenAtLock ? "Logged" : "Last heard", ago(boat.last_heard)],
        ])
      );
      const plain = (text) => String(text ?? "").replace(/[^A-Za-z0-9 .-]/g, "").trim();
      const buttons = element("div", "button-row");
      // Where there is a map on this dashboard, the boat can be found on it:
      // the map fills the screen and goes to the boat, marked out.
      if (here("river-map")) {
        buttons.append(
          actionButton("Show on the map", () => {
            close();
            go(null, { widget: here("river-map"), values: { boat: mmsi } });
          })
        );
      }
      // The Corps does not always know a boat's MMSI; without one there is no page to open.
      const numbered = typeof boat.mmsi === "number";
      if (numbered) buttons.append(actionButton("Vessel page", () => open(`https://www.marinetraffic.com/en/ais/details/ships/mmsi:${Number(mmsi)}`), "button primary"));
      const where = (RIVERS[boat.river] || RIVERS.allegheny).label;
      buttons.append(
        actionButton("Ask Clank about it", () => ask(`Tell me about the boat ${plain(nameOf(boat))}${numbered ? `, MMSI ${Number(mmsi)}` : ""}, on the ${where}. What kind of boat is it and who runs it?`))
      );
      const list = element("div");
      list.append(
        ...[
          ["MMSI", numbered ? String(boat.mmsi) : ""],
          ["Call sign", boat.callsign],
          ["Transponder", boat.seenAtLock ? "" : boat.class === "A" ? "Class A, commercial" : "Class B, small craft"],
          ["Position", boat.seenAtLock ? "" : `${boat.lat.toFixed(4)}, ${boat.lon.toFixed(4)}`],
          ["Known from", boat.seenAtLock ? "The lock keeper's log; no receiver hears it" : ""],
        ]
          .filter(([, value]) => value)
          .map(([label, value]) => listRow({ main: label, aside: value }))
      );
      content.append(buttons, list);
    };
  }

  function boatRow(boat, onTap) {
    const main = element("span");
    main.append(element("strong", "", nameOf(boat)), `  ${kindOf(boat)} · ${nearestTown(boat)}`);
    // A boat not heard for a while, or only logged at a lock, says how long ago.
    const aside = atLock(boat) === "passed"
      ? [bound(boat.lock), ago(boat.last_heard)].filter(Boolean).join(", ")
      : atLock(boat)
        ? doing(boat).toLowerCase()
        : quiet(boat)
          ? `heard ${ago(boat.last_heard)}`
          : moving(boat)
            ? direction(boat) || "moving"
            : doing(boat).toLowerCase();
    return listRow({
      figure: boat.seenAtLock ? "" : moving(boat) ? boat.speed.toFixed(1) : "0",
      main,
      aside,
      onTap,
    });
  }

  registerWidget("river-map", {
    name: "River map",
    description: "Every boat reporting on one of Pittsburgh's rivers, on a map of it. Fill the screen and tap a boat for its page.",
    accent: "var(--teal)",
    title: "River",
    size: [7, 8],
    settings: [
      RIVER_SETTING,
      { key: "source", label: "Boats from", type: "source", kind: "vessels", default: "river_boats" },
      LOCKS_SETTING,
      { key: "labels", label: "Show names", type: "toggle", default: true },
    ],
    styles: `
      .river-map { display: flex; gap: 1.4rem; width: 100%; height: 100%; }
      .river-map-box { position: relative; flex: 1; min-width: 0; min-height: 0; }
      .river-map-side { flex: none; display: flex; flex-direction: column; gap: 1rem; width: min(26rem, 42%); min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .river-map-key { display: flex; flex-wrap: wrap; gap: 0.3rem 1.1rem; color: var(--muted); font-size: 0.85rem; }
      .river-map-key .go { color: var(--accent); }
      .river-map-key .stop { color: var(--peach); }
      .river-map-key .old { color: var(--muted); }
      @media (orientation: portrait) {
        .river-map.full { flex-direction: column; }
        .river-map.full .river-map-side { width: auto; max-height: 45%; }
      }
    ` + PAGE_STYLES,
    // The river is on a real map, with its navigable course picked out, its
    // locks marked, and every boat pointing the way it is going. The map
    // stays between updates; only the boats on it move. Filling the screen,
    // the map can be dragged and pinched and a boat answers a tap.
    render(context) {
      const { body, settings, refresh, load, detail, setTitle, notice, maximized, map, picked, pick } = context;
      const openBoat = (boat) => detail(nameOf(boat), boatPage(boat.mmsi, context), { live: true });
      let known = null;
      const key = riverKey(settings);
      const rivers = key === "all" ? Object.values(RIVERS) : [RIVERS[key]];
      const title = key === "all" ? "Pittsburgh's rivers" : RIVERS[key].label;
      const course = rivers.flatMap((river) => river.path);
      const lats = course.map(([lat]) => lat);
      const lons = course.map(([, lon]) => lon);
      const bounds = [[Math.min(...lats), Math.min(...lons)], [Math.max(...lats), Math.max(...lons)]];
      const lines = rivers.map((river) => ({ points: river.path, colour: "blue", width: 5, opacity: 0.35 }));
      // With all three rivers on one map the locks go unnamed: there is no room.
      const locks = rivers.flatMap((river) =>
        river.locks.map(([name, lat, lon]) => ({ id: `lock ${name}`, lat, lon, shape: "square", colour: "muted", size: 0.6, label: rivers.length === 1 ? name : "" }))
      );
      const wrap = element("div", maximized ? "river-map full" : "river-map");
      const box = element("div", "river-map-box");
      const side = element("div", "river-map-side");
      wrap.append(box);
      if (maximized) wrap.append(side);

      refresh(30, async () => {
        const { boats } = await boatsOf(load, settings);
        const under = boats.filter((boat) => moving(boat) && !quiet(boat));
        const old = boats.filter(quiet);
        setTitle(`${title}: ${boats.length ? `${boats.length} ${boats.length === 1 ? "boat" : "boats"}` : "no boats reporting"}`);
        // A boat that was not on the river before is worth a glance.
        const ids = new Set(boats.map((boat) => boat.mmsi));
        if (known && [...ids].some((id) => !known.has(id))) notice();
        known = ids;

        // On the three-river map the names crowd round the Point, so a tile
        // leaves them to the list; filling the screen shows them.
        const named = settings.labels !== false && (rivers.length === 1 || maximized);
        // The boat picked anywhere on this dashboard is marked out and named,
        // and the map goes to it.
        const chosen = boats.find((boat) => String(boat.mmsi) === picked("boat"));
        const marks = boats.map((boat) => ({
          id: boat.mmsi,
          lat: boat.lat,
          lon: boat.lon,
          shape: moving(boat) ? "arrow" : "dot",
          heading: boat.heading ?? boat.course ?? 0,
          colour: boat === chosen ? "text" : quiet(boat) ? "muted" : moving(boat) ? "accent" : "peach",
          size: boat === chosen ? 1.6 : 1,
          label: named || boat === chosen ? nameOf(boat) : "",
          onTap: maximized ? () => openBoat(boat) : undefined,
        }));
        const node = map("river", { bounds, lines, marks: [...locks, ...marks], look: chosen && [chosen.lat, chosen.lon, 12], moves: maximized });
        if (!box.contains(node)) box.append(node);
        if (maximized) {
          const legend = element("div", "river-map-key");
          for (const [className, glyph, text] of [["go", "navigation-2", "Under way"], ["stop", "anchor", "Stopped, moored or at a lock"], ["old", "clock", "Where it was last heard or logged"]]) {
            const entry = element("span", className);
            entry.append(icon(glyph), ` ${text}`);
            legend.append(entry);
          }
          const fastest = [...under].sort((a, b) => b.speed - a.speed)[0];
          const rows = element("div");
          rows.append(...[...boats].sort((a, b) => fromPoint(b) - fromPoint(a)).map((boat) => boatRow(boat, () => openBoat(boat))));
          if (chosen) {
            const shown = element("div", "button-row");
            shown.append(element("strong", "", `Showing ${nameOf(chosen)}`), actionButton("Show them all", () => pick("boat", null)));
            side.replaceChildren(shown);
          } else {
            side.replaceChildren();
          }
          side.append(
            facts([
              ["Under way", String(under.length)],
              ["Stopped", String(boats.length - under.length - old.length)],
              ["Last known", old.length ? String(old.length) : undefined],
              ["Fastest", fastest ? `${nameOf(fastest)}, ${fastest.speed.toFixed(1)} kn` : undefined],
            ]),
            legend,
            boats.length ? rows : message("Boats appear here as they report. Most pleasure boats carry no transponder, and towboats run mostly on weekdays.")
          );
        }
        if (!body.contains(wrap)) body.replaceChildren(wrap);
      });
    },
  });

  registerWidget("river-boats", {
    name: "Boats on the river",
    description: "Every boat reporting on one of Pittsburgh's rivers, with where it is and what it is doing. Tap one for its page.",
    accent: "var(--blue)",
    title: "On the river",
    size: [5, 5],
    settings: [
      RIVER_SETTING,
      { key: "source", label: "Boats from", type: "source", kind: "vessels", default: "river_boats" },
      LOCKS_SETTING,
      { key: "count", label: "Rows", type: "number", default: 8 },
    ],
    styles: `
      .river-boats { display: flex; flex-direction: column; gap: 0.8rem; }
      .river-boats-count { font-size: max(0.85rem, min(9cqh, 5cqw)); color: var(--muted); }
    ` + PAGE_STYLES,
    render(context) {
      const { body, settings, refresh, load, detail, maximized, picked } = context;
      let order = "recent";
      let all = [];
      const ORDERS = {
        recent: (a, b) => b.last_heard - a.last_heard,
        fast: (a, b) => (b.speed ?? 0) - (a.speed ?? 0),
        upriver: (a, b) => fromPoint(b) - fromPoint(a),
      };
      const openBoat = (boat) => detail(nameOf(boat), boatPage(boat.mmsi, context), { live: true });
      const draw = () => {
        const wrap = element("div", "river-boats");
        if (maximized) {
          wrap.append(
            choice([["recent", "Last heard"], ["fast", "Fastest"], ["upriver", "Upriver first"]], order, (value) => {
              order = value;
              draw();
            })
          );
        }
        if (!all.length) {
          wrap.append(message("No boats reporting on the river right now"));
          return body.replaceChildren(wrap);
        }
        const old = all.filter(quiet).length;
        const under = all.filter((boat) => moving(boat) && !quiet(boat)).length;
        const parts = [`${under} under way`, `${all.length - under - old} stopped`];
        if (old) parts.push(`${old} last known`);
        wrap.append(element("div", "river-boats-count", `${parts.join(", ")} · speeds in knots`));
        const rows = element("div");
        const sorted = [...all].sort(ORDERS[order]);
        const chosen = picked("boat");
        rows.append(
          ...(maximized ? sorted : sorted.slice(0, settings.count || 8)).map((boat) => {
            const row = boatRow(boat, () => openBoat(boat));
            row.classList.toggle("picked", String(boat.mmsi) === chosen);
            return row;
          })
        );
        wrap.append(rows);
        body.replaceChildren(wrap);
      };
      refresh(30, async () => {
        all = (await boatsOf(load, settings)).boats;
        draw();
      });
    },
  });
}
