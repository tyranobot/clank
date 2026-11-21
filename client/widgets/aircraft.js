"use strict";
// Aircraft overhead, from the `aircraft` source (ADSB.lol, kind "aircraft"):
// a radar scope, the nearest plane, and a list sorted by distance. Each is
// centred on the device's own location when it will give one, and on the place
// in the config otherwise.
{
  const SVG = "http://www.w3.org/2000/svg";
  const RANGE_NM = 25;
  // One turn of the radar sweep, and how wide the sweep's wedge is in degrees.
  const SWEEP_MS = 6000;
  const SWEEP_WIDTH = 45;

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

  function svgNode(tag, attrs = {}) {
    const node = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  }

  function planes(data) {
    if (!data || !Array.isArray(data.ac)) throw new Error("No aircraft data yet");
    return data.ac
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

  const typeName = (plane) => TYPE_NAMES[plane.t] || plane.t || "Unknown type";
  const altitudeText = (plane) =>
    plane.onGround ? "On the ground" : plane.altitude === null ? "Altitude unknown" : `${plane.altitude.toLocaleString()} ft`;
  const compass = (degrees) => ["N", "NE", "E", "SE", "S", "SW", "W", "NW"][Math.round(degrees / 45) % 8];
  const distanceText = (plane) => `${plane.dst.toFixed(1)} nm ${compass(plane.dir ?? 0)}`;
  const climbText = (plane) => {
    const rate = plane.baro_rate ?? plane.geom_rate ?? 0;
    if (plane.onGround) return "";
    if (rate > 300) return "climbing";
    if (rate < -300) return "descending";
    return "level";
  };

  function detail(plane) {
    const wrap = element("div", "plane-detail");
    const rows = [
      ["Aircraft", typeName(plane)],
      ["Registration", plane.r || "Unknown"],
      ["Altitude", `${altitudeText(plane)}${climbText(plane) ? ", " + climbText(plane) : ""}`],
      ["Ground speed", plane.gs ? `${Math.round(plane.gs)} knots` : "Unknown"],
      ["Heading", plane.heading === null ? "Unknown" : `${Math.round(plane.heading)} degrees, ${compass(plane.heading)}`],
      ["From here", distanceText(plane)],
      ["Squawk", plane.squawk || "None"],
    ];
    for (const [label, value] of rows) {
      wrap.append(listRow({ main: label, aside: value }));
    }
    return wrap;
  }

  registerWidget("plane-radar", {
    name: "Plane radar",
    description: "Aircraft around you on a radar scope. Tap a plane for details.",
    accent: "var(--green)",
    title: "Overhead",
    size: [7, 8],
    settings: [
      { key: "source", label: "Aircraft from", type: "source", kind: "aircraft", default: "aircraft" },
      PLACE_SETTING,
      { key: "labels", label: "Show callsigns", type: "toggle", default: true },
    ],
    styles: `
      .plane-radar { width: 100%; height: 100%; display: flex; align-items: center; justify-content: center; }
      .plane-radar svg { width: 100%; height: 100%; overflow: visible; }
      .plane-radar .ring { fill: none; stroke: var(--line); stroke-width: 0.4; }
      .plane-radar .axis { stroke: var(--line); stroke-width: 0.3; stroke-dasharray: 1 1.5; }
      .plane-radar .ring-label { fill: var(--muted); font-size: 3px; }
      .plane-radar .home { fill: var(--accent); }
      .plane-radar .cardinal { fill: var(--muted); font-size: 4px; font-weight: 600; text-anchor: middle; dominant-baseline: middle; }
      .plane-radar .sweep { fill: var(--accent); opacity: 0.08; transform-origin: 50px 50px; animation: plane-sweep 6s linear infinite; }
      .plane-radar g[data-direct] { cursor: pointer; }
      .plane-radar .plane { fill: var(--accent); cursor: pointer; }
      .plane-radar .plane.ground { fill: var(--muted); }
      .plane-radar .plane.low { fill: var(--peach); }
      .plane-radar .callsign { fill: var(--text); font-size: 3px; }
      .plane-radar .alt { fill: var(--muted); font-size: 2.5px; }
      @keyframes plane-sweep { to { transform: rotate(360deg); } }
    `,
    // Like a real scope, a plane's blip moves only when the sweep passes over
    // it: new data is held until the sweep's leading edge reaches the plane's
    // bearing, and a plane that has left fades out the same way. The sweep
    // runs on the wall clock, so it keeps its place when the widget is redrawn.
    render({ body, settings, refresh, every, load, expand, setTitle }) {
      // Where the leading edge of the sweep points, in degrees counted up
      // without wrapping, at a given moment.
      const edgeAt = (ms) => (ms / SWEEP_MS) * 360 + SWEEP_WIDTH;
      const svg = scope();
      const layer = svgNode("g");
      svg.append(layer);
      const wrap = element("div", "plane-radar");
      wrap.append(svg);

      let latest = new Map(); // hex -> plane, from the newest data
      const shown = new Map(); // hex -> { plane, group }, what the scope shows
      let lastEdge = edgeAt(Date.now());

      // Draw a plane's blip where the newest data puts it, and make it glow.
      const paint = (plane) => {
        const old = shown.get(plane.hex);
        const group = blip(plane);
        if (old) old.group.replaceWith(group);
        else layer.append(group);
        shown.set(plane.hex, { plane, group });
        group.addEventListener("click", (event) => {
          event.stopPropagation();
          const current = shown.get(plane.hex)?.plane ?? plane;
          expand(current.callsign, (content) => content.append(detail(current)));
        });
        group.querySelector(".plane").animate([{ opacity: 1 }, { opacity: 0.45 }], {
          duration: SWEEP_MS * 0.9,
          easing: "ease-out",
          fill: "forwards",
        });
      };

      refresh(30, async () => {
        const list = planes(await load(settings.source || "aircraft", await placeFor(settings)));
        setTitle(`Overhead: ${list.length} ${list.length === 1 ? "plane" : "planes"}`);
        latest = new Map(list.map((plane) => [plane.hex, plane]));
        // The first time, show everything at once rather than an empty scope.
        if (!body.contains(wrap)) {
          list.forEach(paint);
          body.replaceChildren(wrap);
        }
      });

      // Each moment, update the planes whose bearing the sweep has just crossed.
      every(100, () => {
        const edge = edgeAt(Date.now());
        const crossed = (bearing) => Math.floor((edge - bearing) / 360) > Math.floor((lastEdge - bearing) / 360);
        for (const plane of latest.values()) {
          if (crossed(plane.dir ?? 0)) paint(plane);
        }
        for (const [hex, { plane, group }] of shown) {
          if (!latest.has(hex) && crossed(plane.dir ?? 0)) {
            group.remove();
            shown.delete(hex);
          }
        }
        lastEdge = edge;
      });

      // The fixed parts of the scope: sweep, range rings, axes, compass points.
      function scope() {
        const svg = svgNode("svg", { viewBox: "-4 -4 108 108" });
        const sweep = svgNode("path", { class: "sweep", d: "M50 50 L50 4 A46 46 0 0 1 82.5 17.5 Z" });
        // Start the animation part-way round, so it matches the wall clock.
        sweep.style.animationDelay = `-${Date.now() % SWEEP_MS}ms`;
        svg.append(sweep);
        for (const fraction of [1, 2 / 3, 1 / 3]) {
          svg.append(svgNode("circle", { class: "ring", cx: 50, cy: 50, r: 46 * fraction }));
          const label = svgNode("text", { class: "ring-label", x: 51, y: 50 - 46 * fraction + 3.5 });
          label.textContent = `${Math.round(RANGE_NM * fraction)} nm`;
          svg.append(label);
        }
        svg.append(svgNode("line", { class: "axis", x1: 50, y1: 4, x2: 50, y2: 96 }));
        svg.append(svgNode("line", { class: "axis", x1: 4, y1: 50, x2: 96, y2: 50 }));
        for (const [text, x, y] of [["N", 50, 0], ["E", 100, 50], ["S", 50, 100], ["W", 0, 50]]) {
          const node = svgNode("text", { class: "cardinal", x, y });
          node.textContent = text;
          svg.append(node);
        }
        svg.append(svgNode("circle", { class: "home", cx: 50, cy: 50, r: 1.2 }));
        return svg;
      }

      // One plane: an arrow along its heading, with its callsign and height.
      function blip(plane) {
        const radius = Math.min(plane.dst / RANGE_NM, 1) * 46;
        const angle = ((plane.dir ?? 0) * Math.PI) / 180;
        const x = 50 + radius * Math.sin(angle);
        const y = 50 - radius * Math.cos(angle);
        const group = svgNode("g", { transform: `translate(${x.toFixed(2)} ${y.toFixed(2)})`, "data-direct": "" });
        const kind = plane.onGround ? "ground" : plane.altitude !== null && plane.altitude < 10000 ? "low" : "";
        const glyph = svgNode("path", {
          class: `plane ${kind}`,
          d: "M0 -2.6 L1.7 2 L0 1.1 L-1.7 2 Z",
          transform: `rotate(${plane.heading ?? 0})`,
        });
        group.append(glyph);
        if (settings.labels) {
          const flipLeft = x > 78;
          const name = svgNode("text", { class: "callsign", x: flipLeft ? -3 : 3, y: -0.3, "text-anchor": flipLeft ? "end" : "start" });
          name.textContent = plane.callsign;
          const alt = svgNode("text", { class: "alt", x: flipLeft ? -3 : 3, y: 2.6, "text-anchor": flipLeft ? "end" : "start" });
          alt.textContent = plane.onGround ? "ground" : plane.altitude === null ? "" : `${Math.round(plane.altitude / 100)}`.padStart(3, "0");
          group.append(name, alt);
        }
        return group;
      }
    },
  });

  registerWidget("plane-nearest", {
    name: "Nearest plane",
    description: "The aircraft closest to you right now.",
    accent: "var(--sky)",
    title: "Nearest",
    size: [5, 3],
    settings: [{ key: "source", label: "Aircraft from", type: "source", kind: "aircraft", default: "aircraft" }, PLACE_SETTING],
    styles: `
      .plane-nearest { display: flex; flex-direction: column; justify-content: center; height: 100%; gap: 0.2em; }
      .plane-nearest-call { font-size: min(32cqh, 13cqw); font-weight: 300; line-height: 1; color: var(--accent); }
      .plane-nearest-type { font-size: max(0.9rem, min(14cqh, 6cqw)); }
      .plane-nearest-meta { font-size: max(0.85rem, min(11cqh, 5cqw)); color: var(--muted); }
    `,
    render({ body, settings, refresh, load, number, notice }) {
      // Which plane was nearest when last drawn, to tell when another takes its place.
      let lastNearest = null;
      refresh(30, async () => {
        const nearest = planes(await load(settings.source || "aircraft", await placeFor(settings))).find((plane) => !plane.onGround);
        if (!nearest) {
          body.replaceChildren(message("No planes in the air nearby"));
          return;
        }
        const wrap = element("div", "plane-nearest");
        // Height and speed roll as the plane climbs, descends and turns (the kit's numbers).
        const meta = element("div", "plane-nearest-meta");
        if (nearest.altitude === null) meta.append(altitudeText(nearest));
        else meta.append(number("altitude", Math.round(nearest.altitude / 100) * 100, { suffix: " ft" }));
        if (nearest.gs) meta.append("  ·  ", number("speed", Math.round(nearest.gs), { suffix: " kt" }));
        meta.append(`  ·  ${distanceText(nearest)}`);
        const call = element("div", "plane-nearest-call");
        call.append(icon("plane"), ` ${nearest.callsign}`);
        wrap.append(call, element("div", "plane-nearest-type", typeName(nearest)), meta);
        body.replaceChildren(wrap);
        // A different plane overhead is the thing worth a glance.
        if (lastNearest !== null && lastNearest !== nearest.callsign) notice();
        lastNearest = nearest.callsign;
      });
    },
  });

  registerWidget("plane-list", {
    name: "Planes nearby",
    description: "Every aircraft nearby, nearest first. Tap one for details.",
    accent: "var(--blue)",
    title: "Nearby",
    size: [5, 5],
    settings: [
      { key: "source", label: "Aircraft from", type: "source", kind: "aircraft", default: "aircraft" },
      PLACE_SETTING,
      { key: "count", label: "Rows", type: "number", default: 8 },
    ],
    render({ body, settings, refresh, load, expand, maximized }) {
      refresh(30, async () => {
        const list = planes(await load(settings.source || "aircraft", await placeFor(settings))).slice(0, maximized ? 50 : settings.count);
        if (!list.length) {
          body.replaceChildren(message("No aircraft within range"));
          return;
        }
        body.replaceChildren(
          ...list.map((plane) =>
            listRow({
              figure: `${plane.dst.toFixed(0)}`,
              main: `${plane.callsign}  ${typeName(plane)}`,
              aside: plane.onGround ? "ground" : plane.altitude === null ? "" : `${(plane.altitude / 1000).toFixed(1)}k ft`,
              onTap: () => expand(plane.callsign, (content) => content.append(detail(plane))),
            }),
          ),
        );
      });
    },
  });
}
