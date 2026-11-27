"use strict";
// Aircraft overhead, from the `aircraft` source (adsb.fi or ADSB.lol, kind "aircraft"):
// a map, the nearest plane, and a list sorted by distance. Each is
// centred on the device's own location when it will give one, and on the place
// in the config otherwise. With any of them filling the screen, a tap on a
// plane opens that plane's page: what it is, whose it is, where its flight
// usually runs (the `aircraft_route` source), and its height, speed and
// heading, which stay live while the page is open. Filling the screen, each
// offers a choice of kind (airliners, small planes, helicopters), which the
// others on the dashboard follow.
{
  const RANGE_NM = 25;
  // Below this a plane is drawn as low: coming in, going out or just passing.
  const LOW_FT = 10000;

  const TYPE_NAMES = {
    B737: "Boeing 737", B738: "Boeing 737-800", B739: "Boeing 737-900", B38M: "Boeing 737 MAX 8",
    B39M: "Boeing 737 MAX 9", B752: "Boeing 757", B763: "Boeing 767", B772: "Boeing 777",
    B77W: "Boeing 777-300", B788: "Boeing 787-8", B789: "Boeing 787-9", A319: "Airbus A319",
    A320: "Airbus A320", A321: "Airbus A321", A20N: "Airbus A320neo", A21N: "Airbus A321neo",
    A332: "Airbus A330", A333: "Airbus A330", A359: "Airbus A350", BCS1: "Airbus A220-100",
    BCS3: "Airbus A220-300", E170: "Embraer 170", E75L: "Embraer 175", E75S: "Embraer 175",
    E145: "Embraer 145", CRJ2: "CRJ-200", CRJ7: "CRJ-700", CRJ9: "CRJ-900", C172: "Cessna 172",
    C182: "Cessna 182", C650: "Citation III", C560: "Citation V", C68A: "Citation Latitude",
    BE33: "Bonanza", BE35: "Bonanza", BE36: "Bonanza", PC12: "Pilatus PC-12", SR22: "Cirrus SR22",
    P28A: "Piper Cherokee", GLF4: "Gulfstream IV", GLF5: "Gulfstream V", CL30: "Challenger 300",
  };

  // What kind of aircraft a plane says it is (its ADS-B emitter category).
  const CATEGORIES = {
    A1: "Light aircraft", A2: "Small aircraft", A3: "Airliner", A4: "Large airliner", A5: "Heavy airliner",
    A6: "High-performance jet", A7: "Helicopter", B1: "Glider", B2: "Balloon or airship", B4: "Ultralight",
    B6: "Drone", C1: "Emergency vehicle", C2: "Service vehicle",
  };

  // The kinds a person can narrow the planes to, from the ADS-B emitter
  // category. The pick is shared on the dashboard as the "kind" topic, so the
  // map, the list and the nearest plane all show the same kind.
  const KINDS = [
    ["all", "All", "plane", "planes"],
    ["airliner", "Airliners", "airliner", "airliners"],
    ["small", "Small", "small plane", "small planes"],
    ["helicopter", "Helicopters", "helicopter", "helicopters"],
    ["other", "Other", "other aircraft", "other aircraft"],
  ];
  // Some planes report a category that does not fit (a 737 calling itself
  // small) or none at all, so the type code is asked first.
  const AIRLINER_TYPE = /^(B7\d|B3[789]M|A3[0-9]|A2[01]N|A3\d\d|E1[79]\d|E7\d|E2\d|CRJ|BCS|DH8|AT[47])/;
  const HELICOPTER_TYPE = /^(EC\d|AS[35]|B06|B4\d\d|S76|S92|A1[0-6]\d|AW\d|R[24]4|R66|H60|UH1|H\d\d\d|MD5|EXPL)/;
  const kindOf = (plane) => {
    if (HELICOPTER_TYPE.test(plane.t || "")) return "helicopter";
    if (AIRLINER_TYPE.test(plane.t || "")) return "airliner";
    if (["A3", "A4", "A5"].includes(plane.category)) return "airliner";
    if (["A1", "A2"].includes(plane.category)) return "small";
    if (plane.category === "A7") return "helicopter";
    return "other";
  };
  const kindNow = (picked) => (KINDS.some(([value]) => value === picked("kind")) ? picked("kind") : "all");
  const ofKind = (list, kind) => (kind === "all" ? list : list.filter((plane) => kindOf(plane) === kind));
  const kindWord = (kind, count) => {
    const [, , one, many] = KINDS.find(([value]) => value === kind) || KINDS[0];
    return count === 1 ? one : many;
  };
  // The choice of kind, on one compact row, each with how many there are now
  // in small figures. A kind with none is left off, unless it is the one picked.
  const kindChoice = (list, kind, pick) => {
    const shown = KINDS.filter(([value]) => value === "all" || value === kind || ofKind(list, value).length);
    const row = choice(
      shown.map(([value, label]) => [value, label]),
      kind,
      (value) => pick("kind", value === "all" ? null : value)
    );
    row.classList.add("plane-kinds");
    row.setAttribute("data-noswipe", "");
    [...row.children].forEach((button, at) => button.append(element("span", "plane-kind-count", String(ofKind(list, shown[at][0]).length))));
    return row;
  };

  // Transponder codes that mean something by themselves.
  const SQUAWKS = { 1200: "flying by sight", 7500: "hijack", 7600: "radio failure", 7700: "emergency" };

  // Airline flights whose callsign the route source did not know, so that a
  // live page does not ask for them again each time it is redrawn.
  const routeless = new Set();

  function planes(data) {
    // ADSB.lol calls the list "ac"; adsb.fi calls it "aircraft".
    const list = data?.ac ?? data?.aircraft;
    if (!Array.isArray(list)) throw new Error("No aircraft data yet");
    return list
      .filter((plane) => typeof plane.dst === "number")
      .map((plane) => ({
        ...plane,
        callsign: (plane.flight || plane.r || plane.hex || "").trim() || "Unknown",
        onGround: plane.alt_baro === "ground",
        altitude: typeof plane.alt_baro === "number" ? plane.alt_baro : null,
        heading: plane.track ?? plane.true_heading ?? null,
      }))
      .sort((a, b) => a.dst - b.dst);
  }

  // Registry names arrive in capitals ("UNITED AIRLINES INC"); long words are
  // lowered, short ones (LLC, INC, UPS) are left as they came.
  const tidy = (text) => String(text).replace(/[A-Z]{4,}/g, (word) => word[0] + word.slice(1).toLowerCase());
  const typeName = (plane) => TYPE_NAMES[plane.t] || (plane.desc ? tidy(plane.desc) : plane.t) || "Unknown type";
  const operatorName = (plane) => (plane.ownOp ? tidy(plane.ownOp) : "");
  const altitudeText = (plane) =>
    plane.onGround ? "On the ground" : plane.altitude === null ? "Altitude unknown" : `${plane.altitude.toLocaleString()} ft`;
  const shortAltitude = (plane) => (plane.onGround ? "ground" : plane.altitude === null ? "" : `${(plane.altitude / 1000).toFixed(1)}k ft`);
  const compass = (degrees) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(degrees / 45) % 8];
  const distanceText = (plane) => `${plane.dst.toFixed(1)} nm ${compass(plane.dir ?? 0)}`;
  const climbRate = (plane) => plane.baro_rate ?? plane.geom_rate ?? 0;
  const climbText = (plane) => {
    if (plane.onGround) return "";
    if (climbRate(plane) > 300) return "climbing";
    if (climbRate(plane) < -300) return "descending";
    return "level";
  };

  // The planes of a widget, read afresh: every widget and every page uses this.
  async function nearby(load, settings) {
    return planes(await load(settings.source || "aircraft", await placeFor(settings)));
  }

  // Miles between two points on the earth.
  const EARTH_MILES = 3958.8;
  const radians = (degrees) => (degrees * Math.PI) / 180;
  function milesBetween(lat1, lon1, lat2, lon2) {
    const a = Math.sin(radians(lat2 - lat1) / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(radians(lon2 - lon1) / 2) ** 2;
    return 2 * EARTH_MILES * Math.asin(Math.min(1, Math.sqrt(a)));
  }
  const bearing = (lat1, lon1, lat2, lon2) =>
    Math.atan2(
      Math.sin(radians(lon2 - lon1)) * Math.cos(radians(lat2)),
      Math.cos(radians(lat1)) * Math.sin(radians(lat2)) - Math.sin(radians(lat1)) * Math.cos(radians(lat2)) * Math.cos(radians(lon2 - lon1))
    );

  // Whether a timetable route could be the one this plane is flying now. The
  // route source knows only where a flight number usually runs, and airlines
  // reuse numbers, so a route is shown only when the plane is where that route
  // would put it: low or on the ground only near one of its two airports, and
  // in the air no more than a hundred miles off the line between them.
  function routeFits(plane, route) {
    if (!Number.isFinite(plane.lat) || !Number.isFinite(plane.lon)) return false;
    const [from, to] = [route.origin, route.destination];
    if (![from.latitude, from.longitude, to.latitude, to.longitude].every(Number.isFinite)) return false;
    const fromHere = milesBetween(from.latitude, from.longitude, plane.lat, plane.lon);
    const toHere = milesBetween(to.latitude, to.longitude, plane.lat, plane.lon);
    const low = plane.onGround || (plane.altitude !== null && plane.altitude < LOW_FT);
    if (low) return Math.min(fromHere, toHere) <= 60;
    const length = milesBetween(from.latitude, from.longitude, to.latitude, to.longitude);
    const offLine = Math.abs(
      Math.asin(Math.sin(fromHere / EARTH_MILES) * Math.sin(bearing(from.latitude, from.longitude, plane.lat, plane.lon) - bearing(from.latitude, from.longitude, to.latitude, to.longitude)))
    ) * EARTH_MILES;
    return offLine <= 100 && fromHere <= length + 100 && toHere <= length + 100;
  }

  // Where this flight is going, or null: the flight number's usual route,
  // and only if it fits where the plane is (routeFits). Only airline callsigns
  // (three letters, then the flight number) are asked about.
  async function routeOf(plane, load) {
    const callsign = (plane.flight || "").trim();
    if (!/^[A-Z]{3}\d[A-Z0-9]{0,4}$/.test(callsign) || routeless.has(callsign)) return null;
    try {
      const route = (await load("aircraft_route", { callsign })).response?.flightroute;
      if (route?.origin && route?.destination) return routeFits(plane, route) ? route : null;
    } catch {
      // Not a flight the route source knows; the page does without.
    }
    routeless.add(callsign);
    return null;
  }

  // The airports round here (the aircraft_airports source), or none. The box
  // asked for is round where the planes are counted from, in half degrees, so
  // it stays the same from one refresh to the next.
  async function airportsNear(list, settings, load) {
    const home = homeOf(await placeFor(settings), list);
    if (!home) return [];
    const half = (value) => Math.round(value * 2) / 2;
    const [lat, lon] = [half(home.lat), half(home.lon)];
    const box = { south: String(lat - 1), west: String(lon - 1), north: String(lat + 1), east: String(lon + 1) };
    try {
      const airports = await load("aircraft_airports", box);
      return Array.isArray(airports) ? airports.filter((airport) => Number.isFinite(airport.lat) && Number.isFinite(airport.lon)) : [];
    } catch {
      return [];
    }
  }

  // What a plane is doing at an airport near it, worked out from what it
  // broadcasts: where it is, how high, and which way it is going. It is
  // { doing: "ground" | "left" | "landing", airport } or null when the plane
  // is just passing. A takeoff is a plane climbing within 15 miles of an
  // airport behind it, below 6,000 ft over the field; a landing is one coming
  // down within 40 miles, pointed at the airport and low enough to reach it.
  function localMove(plane, airports) {
    if (!Number.isFinite(plane.lat) || !Number.isFinite(plane.lon) || !airports.length) return null;
    const near = airports
      .map((airport) => ({ airport, miles: milesBetween(plane.lat, plane.lon, airport.lat, airport.lon) }))
      .sort((a, b) => a.miles - b.miles);
    if (plane.onGround) return near[0].miles <= 3 ? { doing: "ground", airport: near[0].airport } : null;
    if (plane.altitude === null || plane.heading === null) return null;
    const over = (airport) => plane.altitude - (airport.elev ?? 0) * 3.281;
    const degrees = (value) => ((value * 180) / Math.PI + 360) % 360;
    const apart = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
    const rate = climbRate(plane);
    if (rate > 300) {
      const from = near.find(
        ({ airport, miles }) => miles <= 15 && over(airport) < 6000 && (miles < 2 || apart(degrees(bearing(airport.lat, airport.lon, plane.lat, plane.lon)), plane.heading) <= 75)
      );
      return from ? { doing: "left", airport: from.airport } : null;
    }
    if (rate < -300) {
      const to = near.find(
        ({ airport, miles }) =>
          miles <= 40 && over(airport) < 12000 && over(airport) <= miles * 600 + 2000 && (miles < 3 || apart(degrees(bearing(plane.lat, plane.lon, airport.lat, airport.lon)), plane.heading) <= 30)
      );
      return to ? { doing: "landing", airport: to.airport } : null;
    }
    return null;
  }
  // A weather station's name for its airport, made short and plain for a map:
  // "Pittsburgh/Allegheny Cnty" becomes "Allegheny County".
  const shortAirport = (name) =>
    String(name ?? "")
      .replace(/^.*\//, "")
      .replace(/\bCnty\b/g, "County")
      .replace(/\bRgnl\b/g, "Regional")
      .replace(/\b(Arpt|Muni|Airport)\b/g, "")
      .replace(/\s+/g, " ")
      .trim();
  const MOVE_WORDS = { ground: "On the ground at", left: "Just took off from", landing: "Coming in to land at" };
  const moveText = (move) => `${MOVE_WORDS[move.doing]} ${move.airport.code || move.airport.icao}`;

  const airportCode = (airport) => airport.iata_code || airport.icao_code || "";
  const routeText = (route) => `${airportCode(route.origin)} to ${airportCode(route.destination)}`;

  // Styles for the page of one plane, shared by the three widgets.
  const PAGE_STYLES = `
    .plane-kinds { align-self: center; margin-inline: auto; flex: none; flex-wrap: nowrap; gap: 0.1rem; padding: 0.15rem; overflow-x: auto; scrollbar-width: none; }
    .plane-kinds .choice-option { display: inline-flex; align-items: baseline; gap: 0.35em; flex: none; padding: 0.3rem 0.75rem; white-space: nowrap; }
    .plane-controls { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 0.6rem 1rem; }
    .plane-controls .plane-kinds { margin-inline: 0; }
    .plane-controls .choice { padding: 0.15rem; gap: 0.1rem; }
    .plane-controls .choice-option { padding: 0.3rem 0.75rem; }
    .plane-kind-count { font-size: 0.78em; font-variant-numeric: tabular-nums; opacity: 0.75; }
    .plane-page-head { display: flex; align-items: center; gap: 1rem; }
    .plane-page-arrow { flex: none; display: grid; place-items: center; width: 3.4rem; height: 3.4rem; border: 1px solid var(--line); border-radius: 50%; color: var(--accent); font-size: 1.6rem; }
    .plane-page-type { font-size: 1.3rem; font-weight: 500; }
    .plane-page-route { display: flex; align-items: center; gap: 1rem; padding: 0.9rem 1.1rem; border: 1px solid var(--line); border-radius: 1rem; background: var(--bg); }
    .plane-page-airport { flex: 1; min-width: 0; }
    .plane-page-airport:last-child { text-align: right; }
    .plane-page-code { font-size: 2rem; font-weight: 300; line-height: 1.1; }
    .plane-page-move .plane-page-airport:last-child { text-align: left; }
    .plane-page-route .icon { flex: none; color: var(--accent); font-size: 1.4rem; }
    .plane-page-alert { color: var(--red); font-weight: 600; }
  `;

  // One plane in full. The page is opened live, so it finds the plane again
  // by its address each time the widget has new data, and its figures roll.
  function planePage(hex, { load, settings, number, ask, open, go, here }) {
    return async (content, close) => {
      const everyone = await nearby(load, settings);
      const plane = everyone.find((other) => other.hex === hex);
      if (!plane) throw new Error("That plane has flown out of range.");

      const head = element("div", "plane-page-head");
      const arrow = element("div", "plane-page-arrow");
      const glyph = icon("plane");
      // The icon is drawn pointing north-east; turn it to the plane's heading.
      glyph.style.transform = `rotate(${(plane.heading ?? 45) - 45}deg)`;
      arrow.append(glyph);
      const what = element("div");
      what.append(
        element("div", "plane-page-type", typeName(plane)),
        element("div", "muted", [operatorName(plane), CATEGORIES[plane.category]].filter(Boolean).join(" · "))
      );
      head.append(arrow, what);
      content.append(head);

      const meaning = SQUAWKS[plane.squawk];
      if (meaning && plane.squawk !== "1200") content.append(element("p", "plane-page-alert", `Squawking ${plane.squawk}: ${meaning}`));

      const route = await routeOf(plane, load);
      if (route) {
        const strip = element("div", "plane-page-route");
        const airport = (place) => {
          const side = element("div", "plane-page-airport");
          side.append(element("div", "plane-page-code", airportCode(place)), element("div", "muted", place.municipality || place.name || ""));
          return side;
        };
        strip.append(airport(route.origin), icon("plane"), airport(route.destination));
        content.append(
          strip,
          element("p", "muted", `${route.airline?.name ?? "This airline"} ${route.callsign_iata ?? route.callsign} usually flies this route, and the plane is where it would be. It is the timetable, not a tracker.`)
        );
      } else {
        // No route that fits: what it is doing at an airport here, if anything,
        // from what the plane itself says.
        const move = localMove(plane, await airportsNear(everyone, settings, load));
        if (move) {
          const strip = element("div", "plane-page-route plane-page-move");
          const side = element("div", "plane-page-airport");
          side.append(element("div", "plane-page-code", move.airport.code || move.airport.icao), element("div", "muted", `${MOVE_WORDS[move.doing]} ${move.airport.name}`));
          strip.append(icon(move.doing === "landing" ? "plane-landing" : "plane-takeoff"), side);
          content.append(strip, element("p", "muted", "Worked out from where the plane is, how high, and which way it is flying."));
        }
      }

      const rate = Math.round(climbRate(plane) / 50) * 50;
      const height = plane.onGround || plane.altitude === null ? altitudeText(plane) : number(`page:${hex}:altitude`, Math.round(plane.altitude / 25) * 25, { suffix: " ft" });
      content.append(
        facts([
          ["Altitude", height],
          ["Climb", plane.onGround ? undefined : Math.abs(rate) < 100 ? "Level" : `${rate > 0 ? "+" : "−"}${Math.abs(rate).toLocaleString()} ft/min`],
          ["Ground speed", plane.gs ? number(`page:${hex}:speed`, Math.round(plane.gs), { suffix: " kt" }) : undefined],
          ["Heading", plane.heading === null ? undefined : `${Math.round(plane.heading)}° ${compass(plane.heading)}`],
          ["From here", distanceText(plane)],
          ["Squawk", plane.squawk ? `${plane.squawk}${meaning ? `, ${meaning}` : ""}` : undefined],
        ])
      );

      // What the plane broadcasts is letters and digits; anything else is
      // dropped before it goes into a link or a request to Clank.
      const plain = (text) => String(text ?? "").replace(/[^A-Za-z0-9 -]/g, "").trim();
      const flight = plain(plane.flight || plane.r);
      const buttons = element("div", "button-row");
      if (flight) buttons.append(actionButton("Flight page", () => open(`https://www.flightaware.com/live/flight/${encodeURIComponent(flight.replace(/ /g, ""))}`), "button primary"));
      // Where there is a map on this dashboard, the plane can be found on it.
      if (here("plane-map")) {
        buttons.append(
          actionButton("Show on the map", () => {
            close();
            go(null, { widget: here("plane-map"), values: { plane: hex } });
          })
        );
      }
      buttons.append(
        actionButton("Live map", () => open(`https://globe.adsbexchange.com/?icao=${encodeURIComponent(plain(hex))}`)),
        actionButton("Ask Clank about it", () =>
          ask(`Tell me about the plane overhead: ${flight ? `flight ${flight}, ` : ""}a ${plain(typeName(plane))}${plane.r ? ` registered ${plain(plane.r)}` : ""}. Where has it come from and where is it going?`)
        )
      );
      content.append(buttons);

      const rows = [
        ["Callsign", plane.callsign],
        ["Registration", plane.r],
        ["Model", plane.desc ? tidy(plane.desc) : plane.t],
        ["Operator", operatorName(plane)],
        ["Built", plane.year],
        ["Autopilot set to", typeof plane.nav_altitude_mcp === "number" && !plane.onGround ? `${(Math.round(plane.nav_altitude_mcp / 100) * 100).toLocaleString()} ft` : ""],
        ["Wind up there", typeof plane.ws === "number" ? `${Math.round(plane.ws)} kt from ${compass(plane.wd ?? 0)}` : ""],
        ["Outside air", typeof plane.oat === "number" ? `${Math.round(plane.oat)} °C` : ""],
        ["Position", typeof plane.lat === "number" ? `${plane.lat.toFixed(3)}, ${plane.lon.toFixed(3)}` : ""],
        ["Last heard", typeof plane.seen === "number" ? (plane.seen < 2 ? "Just now" : `${Math.round(plane.seen)} seconds ago`) : ""],
      ];
      const list = element("div");
      list.append(...rows.filter(([, value]) => value).map(([label, value]) => listRow({ main: label, aside: String(value) })));
      content.append(list);
    };
  }

  // A row for one plane in a full-screen list: what it is and whose, with its
  // height and whether it is climbing.
  function planeRow(plane, onTap) {
    const main = element("span");
    main.append(element("strong", "", plane.callsign), `  ${[typeName(plane), operatorName(plane)].filter(Boolean).join(" · ")}`);
    const aside = element("span");
    const climb = climbText(plane);
    if (climb === "climbing") aside.append(icon("trending-up"), " ");
    if (climb === "descending") aside.append(icon("trending-down"), " ");
    aside.append(shortAltitude(plane));
    return listRow({ figure: plane.dst.toFixed(0), main, aside, onTap });
  }

  registerWidget("plane-nearest", {
    name: "Nearest plane",
    description: "The aircraft closest to you right now. Fill the screen for its route and the next few.",
    accent: "var(--sky)",
    title: "Nearest",
    size: [5, 3],
    settings: [{ key: "source", label: "Aircraft from", type: "source", kind: "aircraft", default: "aircraft" }, PLACE_SETTING],
    styles: `
      .plane-nearest { display: flex; flex-direction: column; justify-content: center; height: 100%; gap: 0.2em; }
      .plane-nearest-call { font-size: min(32cqh, 13cqw); font-weight: 300; line-height: 1; color: var(--accent); }
      .plane-nearest-type { font-size: max(0.9rem, min(14cqh, 6cqw)); }
      .plane-nearest-meta { font-size: max(0.85rem, min(11cqh, 5cqw)); color: var(--muted); }
      .plane-nearest.full { justify-content: flex-start; gap: 1.1rem; overflow-y: auto; scrollbar-width: none; }
      .plane-nearest-hero { display: flex; flex-direction: column; gap: 0.3rem; padding: 1.1rem 1.3rem; border: 1px solid var(--line); border-radius: 1rem; background: var(--bg); color: inherit; font: inherit; text-align: left; cursor: pointer; }
      .plane-nearest-hero:active { transform: scale(0.99); }
      .plane-nearest.full .plane-nearest-call { font-size: min(11cqh, 9cqw); }
      .plane-nearest.full .plane-nearest-type { font-size: 1.3rem; }
      .plane-nearest.full .plane-nearest-meta { font-size: 1rem; }
      .plane-nearest-next { color: var(--muted); font-size: 0.85rem; font-weight: 600; }
    ` + PAGE_STYLES,
    render(context) {
      const { body, settings, refresh, load, number, notice, detail, maximized, picked, pick } = context;
      // Which plane was nearest when last drawn, to tell when another takes its place.
      let lastNearest = null;
      const openPlane = (plane) => detail(plane.callsign, planePage(plane.hex, context), { live: true });
      refresh(30, async () => {
        const kind = kindNow(picked);
        const airborne = (await nearby(load, settings)).filter((plane) => !plane.onGround);
        const flying = ofKind(airborne, kind);
        const [nearest, ...others] = flying;
        if (!nearest) {
          const empty = message(`No ${kindWord(kind, 2)} in the air nearby`);
          if (!maximized) return body.replaceChildren(empty);
          const wrap = element("div", "plane-nearest full");
          wrap.append(kindChoice(airborne, kind, pick), empty);
          return body.replaceChildren(wrap);
        }
        // Height and speed roll as the plane climbs, descends and turns (the kit's numbers).
        const meta = element("div", "plane-nearest-meta");
        if (nearest.altitude === null) meta.append(altitudeText(nearest));
        else meta.append(number("altitude", Math.round(nearest.altitude / 100) * 100, { suffix: " ft" }));
        if (nearest.gs) meta.append("  ·  ", number("speed", Math.round(nearest.gs), { suffix: " kt" }));
        meta.append(`  ·  ${distanceText(nearest)}`);
        const call = element("div", "plane-nearest-call");
        call.append(icon("plane"), ` ${nearest.callsign}`);
        const type = element("div", "plane-nearest-type", typeName(nearest));
        const wrap = element("div", maximized ? "plane-nearest full" : "plane-nearest");
        if (!maximized) {
          wrap.append(call, type, meta);
        } else {
          // Filling the screen: the plane itself opens its page, with whose it
          // is, where it is going and what it is doing; then the next nearest.
          const hero = actionButton("", () => openPlane(nearest), "plane-nearest-hero");
          hero.append(call, type, meta);
          const route = await routeOf(nearest, load);
          const move = route ? null : localMove(nearest, await airportsNear(airborne, settings, load));
          wrap.append(
            kindChoice(airborne, kind, pick),
            hero,
            facts([
              ["Operator", operatorName(nearest)],
              ["Route", route ? routeText(route) : move ? moveText(move) : undefined],
              ["Doing", climbText(nearest).replace(/^./, (letter) => letter.toUpperCase())],
              ["Heading", nearest.heading === null ? undefined : `${Math.round(nearest.heading)}° ${compass(nearest.heading)}`],
              ["Registration", nearest.r],
            ])
          );
          if (others.length) {
            const rows = element("div");
            rows.append(...others.slice(0, 6).map((plane) => planeRow(plane, () => openPlane(plane))));
            wrap.append(element("div", "plane-nearest-next", "Next nearest, in nautical miles"), rows);
          }
        }
        body.replaceChildren(wrap);
        // A different plane overhead is the thing worth a glance.
        if (lastNearest !== null && lastNearest !== nearest.callsign) notice();
        lastNearest = nearest.callsign;
      });
    },
  });

  registerWidget("plane-list", {
    name: "Planes nearby",
    description: "Every aircraft nearby, nearest first. Fill the screen to sort them and tap one for its page.",
    accent: "var(--blue)",
    title: "Nearby",
    size: [5, 5],
    settings: [
      { key: "source", label: "Aircraft from", type: "source", kind: "aircraft", default: "aircraft" },
      PLACE_SETTING,
      { key: "count", label: "Rows", type: "number", default: 8 },
    ],
    styles: `
      .plane-list { display: flex; flex-direction: column; gap: 0.8rem; }
    ` + PAGE_STYLES,
    render(context) {
      const { body, settings, refresh, load, detail, maximized, picked, pick, setTitle } = context;
      // How a full-screen list is ordered, and the planes it last read.
      let order = "near";
      let all = [];
      const ORDERS = {
        near: (a, b) => a.dst - b.dst,
        high: (a, b) => (b.altitude ?? -1) - (a.altitude ?? -1),
        fast: (a, b) => (b.gs ?? 0) - (a.gs ?? 0),
      };
      const openPlane = (plane) => detail(plane.callsign, planePage(plane.hex, context), { live: true });
      const draw = () => {
        // Only the kind picked on this dashboard, if one is.
        const kind = kindNow(picked);
        const shown = ofKind(all, kind);
        setTitle?.(kind === "all" ? "Nearby" : `Nearby ${kindWord(kind, 2)}`);
        const none = message(all.length ? `No ${kindWord(kind, 2)} within range` : "No aircraft within range");
        if (!shown.length && !maximized) return body.replaceChildren(none);
        // The plane picked anywhere on this dashboard is marked out here too.
        const chosen = picked("plane");
        if (!maximized) {
          return body.replaceChildren(
            ...shown.slice(0, settings.count).map((plane) => {
              const row = listRow({ figure: `${plane.dst.toFixed(0)}`, main: `${plane.callsign}  ${typeName(plane)}`, aside: shortAltitude(plane), onTap: () => openPlane(plane) });
              row.classList.toggle("picked", plane.hex === chosen);
              return row;
            })
          );
        }
        // Filling the screen: a choice of order, and whose each plane is.
        const wrap = element("div", "plane-list");
        const rows = element("div");
        rows.append(
          ...[...shown].sort(ORDERS[order]).map((plane) => {
            const row = planeRow(plane, () => openPlane(plane));
            row.classList.toggle("picked", plane.hex === chosen);
            return row;
          })
        );
        const sort = choice([["near", "Nearest"], ["high", "Highest"], ["fast", "Fastest"]], order, (value) => {
          order = value;
          draw();
        });
        // Which kind and which order, side by side on one line.
        const controls = element("div", "plane-controls");
        controls.append(kindChoice(all, kind, pick), sort);
        wrap.append(controls, shown.length ? rows : none);
        body.replaceChildren(wrap);
      };
      refresh(30, async () => {
        all = await nearby(load, settings);
        draw();
      });
    },
  });

  // Where the planes are counted from. The device says, when it will; if not,
  // it is worked back from a plane, which reports where it is and how far and
  // which way that is from here.
  function homeOf(place, list) {
    if (Number.isFinite(place.latitude) && Number.isFinite(place.longitude)) return { lat: place.latitude, lon: place.longitude };
    const plane = list.find((one) => Number.isFinite(one.lat) && Number.isFinite(one.lon) && Number.isFinite(one.dir));
    if (!plane) return null;
    const miles = plane.dst * 1.15078;
    const angle = (plane.dir * Math.PI) / 180;
    return {
      lat: plane.lat - (Math.cos(angle) * miles) / 69,
      lon: plane.lon - (Math.sin(angle) * miles) / (69 * Math.cos((plane.lat * Math.PI) / 180)),
    };
  }

  registerWidget("plane-map", {
    name: "Plane map",
    description: "Aircraft around you on a real map, each pointing the way it is flying. Fill the screen to move the map, and tap a plane for its page.",
    accent: "var(--green)",
    title: "Overhead",
    size: [7, 8],
    settings: [
      { key: "source", label: "Aircraft from", type: "source", kind: "aircraft", default: "aircraft" },
      PLACE_SETTING,
      { key: "labels", label: "Show callsigns", type: "toggle", default: true },
    ],
    styles: `
      .plane-map { display: flex; gap: 1.4rem; width: 100%; height: 100%; }
      .plane-map-box { flex: 1; min-width: 0; min-height: 0; }
      .plane-map-side { flex: none; display: flex; flex-direction: column; gap: 1rem; width: min(24rem, 38%); min-height: 0; overflow-y: auto; scrollbar-width: none; }
      .plane-map-key { display: flex; flex-wrap: wrap; gap: 0.3rem 1.1rem; color: var(--muted); font-size: 0.85rem; }
      .plane-map-key .high { color: var(--accent); }
      .plane-map-key .low { color: var(--peach); }
      @media (orientation: portrait) {
        .plane-map.full { flex-direction: column; }
        .plane-map.full .plane-map-side { width: auto; max-height: 42%; }
      }
    ` + PAGE_STYLES,
    // The map stays put between updates and only the planes on it move. The
    // rings are 10 and 25 nautical miles out. Filling the screen, the map can
    // be dragged and pinched, each plane answers a tap, and a panel of the
    // figures and the full list sits beside it.
    render(context) {
      const { body, settings, refresh, load, detail, setTitle, maximized, map, picked, pick } = context;
      const wrap = element("div", maximized ? "plane-map full" : "plane-map");
      const box = element("div", "plane-map-box");
      const side = element("div", "plane-map-side");
      wrap.append(box);
      if (maximized) wrap.append(side);
      const openPlane = (plane) => detail(plane.callsign, planePage(plane.hex, context), { live: true });
      // The map's marks are drawn from the page's palette, not this widget's,
      // so high planes are named by the widget's own accent to match the key.
      const high = settings.accent || "green";
      const colourOf = (plane) => (plane.onGround ? "muted" : plane.altitude !== null && plane.altitude < LOW_FT ? "peach" : high);
      let home = null;

      refresh(30, async () => {
        const [place, every] = [await placeFor(settings), await nearby(load, settings)];
        // Only the kind picked on this dashboard, if one is.
        const kind = kindNow(picked);
        const list = ofKind(every, kind);
        setTitle(`Overhead: ${list.length} ${kindWord(kind, list.length)}`);
        // Worked out from a plane, home lands a little differently each
        // time; the first answer is kept so the map and its rings stay still.
        home = Number.isFinite(place.latitude) ? homeOf(place, every) : (home ?? homeOf(place, every));
        const reach = RANGE_NM * 1.15078;
        // The plane picked anywhere on this dashboard is drawn larger, and the
        // map goes to it. It keeps its own colour, which says how high it is.
        const chosen = list.find((plane) => plane.hex === picked("plane") && Number.isFinite(plane.lat) && Number.isFinite(plane.lon));
        const marks = list
          .filter((plane) => Number.isFinite(plane.lat) && Number.isFinite(plane.lon))
          .map((plane) => ({
            id: plane.hex,
            lat: plane.lat,
            lon: plane.lon,
            shape: "arrow",
            heading: plane.heading ?? 0,
            colour: colourOf(plane),
            size: plane === chosen ? 1.6 : 1,
            label: settings.labels || plane === chosen ? [plane.callsign, shortAltitude(plane)].filter(Boolean).join("\n") : "",
            onTap: maximized ? () => openPlane(plane) : undefined,
          }));
        if (home) marks.push({ id: "home", lat: home.lat, lon: home.lon, shape: "dot", colour: "text", size: 0.7 });
        // The airports within the rings, each a small square with its code
        // (and, filling the screen, its name), from the aircraft_airports source.
        if (home) {
          for (const airport of await airportsNear(every, settings, load)) {
            if (milesBetween(home.lat, home.lon, airport.lat, airport.lon) > reach * 1.1) continue;
            const code = airport.code || airport.icao;
            marks.unshift({ id: `airport:${airport.icao}`, lat: airport.lat, lon: airport.lon, shape: "square", colour: "overlay1", size: 0.5, label: maximized ? `${code}  ${shortAirport(airport.name)}` : code });
          }
        }
        const node = map("sky", {
          bounds: home && [
            [home.lat - reach / 69, home.lon - reach / (69 * Math.cos((home.lat * Math.PI) / 180))],
            [home.lat + reach / 69, home.lon + reach / (69 * Math.cos((home.lat * Math.PI) / 180))],
          ],
          lines: home ? [10, RANGE_NM].map((nm) => ({ points: mapRing(home.lat, home.lon, nm * 1.15078), colour: "muted", width: 1, opacity: 0.5 })) : [],
          marks,
          look: chosen && [chosen.lat, chosen.lon, 10],
          moves: maximized,
          streets: true,
        });
        if (!box.contains(node)) box.append(node);
        if (maximized) {
          const flying = list.filter((plane) => !plane.onGround);
          const top = (pick) => flying.filter((plane) => pick(plane) != null).sort((a, b) => pick(b) - pick(a))[0];
          const highest = top((plane) => plane.altitude);
          const fastest = top((plane) => plane.gs);
          const key = element("div", "plane-map-key");
          for (const [className, text] of [["high", `Above ${LOW_FT.toLocaleString()} ft`], ["low", "Below it"], ["", "On the ground"]]) {
            const entry = element("span", className);
            entry.append(icon("navigation"), ` ${text}`);
            key.append(entry);
          }
          const rows = element("div");
          rows.append(...list.map((plane) => planeRow(plane, () => openPlane(plane))));
          if (chosen) {
            const shown = element("div", "button-row");
            shown.append(element("strong", "", `Showing ${chosen.callsign}`), actionButton("Show them all", () => pick("plane", null)));
            side.replaceChildren(shown);
          } else {
            side.replaceChildren();
          }
          side.append(
            kindChoice(every, kind, pick),
            facts([
              ["In the air", String(flying.length)],
              ["On the ground", String(list.length - flying.length)],
              ["Highest", highest ? `${highest.callsign}, ${shortAltitude(highest)}` : undefined],
              ["Fastest", fastest ? `${fastest.callsign}, ${Math.round(fastest.gs)} kt` : undefined],
            ]),
            key,
            list.length ? rows : message(`No ${kindWord(kind, 2)} within ${RANGE_NM} nautical miles`)
          );
        }
        if (!body.contains(wrap)) body.replaceChildren(wrap);
      });
    },
  });
}
