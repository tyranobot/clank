"use strict";
// The kit: shared building blocks that make widgets look and move alike.
// Loaded by board.html before board.js; a free-form page may load it too.
//
// Anyone may call these:
//   icon(name)                 a line icon from the Lucide set, in the text colour
//   sparkline(values, options) a small line of recent values, as SVG
//
// A widget gets these from its context (see registerWidget in board.js),
// because they remember things between one drawing of the widget and the next:
//   number(key, value, options)  a number that rolls to its new value
//   chart(key, data)             a time chart that updates in place, with its scales
//   notice()                     a brief glow around the widget: something happened
//   map(key, options)            a real map, with lines and marks laid on it
//
// The libraries behind them are kept in client/vendor/ and served from here,
// so the display depends on no other site: NumberFlow (rolling numbers), uPlot
// (charts), MapLibre (maps), Lucide (icons) and the Inter typeface. The one
// thing fetched from elsewhere is the map itself, which nobody can keep a copy
// of: see MAP_SITE. docs/clank-playbook.md says when to use what.

const SVG_SPACE = "http://www.w3.org/2000/svg";
const FLASH_MS = 1400;
const ICON_NAME = /^[a-z0-9-]+$/;

// A line icon by its Lucide name ("plane", "cloud-rain", "trophy"); the names
// are the files in client/vendor/lucide/. It takes the colour of the text
// around it and the size of the font, like a letter.
function icon(name, className = "") {
  const node = element("span", `icon ${className}`.trim());
  node.setAttribute("aria-hidden", "true");
  if (ICON_NAME.test(name)) node.style.setProperty("--icon", `url("/client/vendor/lucide/${name}.svg")`);
  return node;
}

// A line through a run of values, scaled to fill a 100 x 40 box and stretched
// to whatever size the stylesheet gives it. `baseline` draws a dashed line at
// a value worth comparing with (yesterday's close, say). The line takes the
// current text colour; put a class on it to choose another.
function sparkline(values, { baseline, className = "" } = {}) {
  const svg = document.createElementNS(SVG_SPACE, "svg");
  svg.setAttribute("viewBox", "0 0 100 40");
  svg.setAttribute("preserveAspectRatio", "none");
  svg.setAttribute("class", `sparkline ${className}`.trim());
  const points = values.filter((value) => value != null && Number.isFinite(value));
  if (points.length < 2) return svg;
  const all = baseline == null ? points : [...points, baseline];
  const low = Math.min(...all);
  const span = Math.max(...all) - low || 1;
  const y = (value) => 38 - ((value - low) / span) * 36;
  if (baseline != null) {
    const base = document.createElementNS(SVG_SPACE, "line");
    for (const [name, value] of [["x1", 0], ["x2", 100], ["y1", y(baseline)], ["y2", y(baseline)]]) base.setAttribute(name, value);
    base.setAttribute("class", "sparkline-base");
    svg.append(base);
  }
  const line = document.createElementNS(SVG_SPACE, "polyline");
  line.setAttribute("points", points.map((value, index) => `${(index / (points.length - 1)) * 100},${y(value)}`).join(" "));
  svg.append(line);
  return svg;
}

// uPlot is only fetched by a dashboard that draws a chart.
let chartLibrary = null;
function loadChartLibrary() {
  chartLibrary ??= new Promise((resolve, reject) => {
    const sheet = element("link");
    sheet.rel = "stylesheet";
    sheet.href = "/client/vendor/uplot.css";
    const script = element("script");
    script.src = "/client/vendor/uplot.js";
    script.addEventListener("load", () => resolve(window.uPlot));
    script.addEventListener("error", () => reject(new Error("The chart library could not be loaded")));
    document.head.append(sheet, script);
  });
  return chartLibrary;
}

// A palette name ("green") or role ("accent") as the colour it stands for now.
function paletteColour(name) {
  const style = getComputedStyle(document.documentElement);
  return style.getPropertyValue(`--${name}`).trim() || style.getPropertyValue("--accent").trim();
}

// That colour, mostly transparent, for shading under a line. The palette is
// written as six-digit hex, which is all this reads.
function faint(colour, strength = 0.16) {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour);
  return hex ? `rgba(${hex.slice(1).map((part) => parseInt(part, 16)).join(", ")}, ${strength})` : undefined;
}

// ---- Maps ----
//
// MapLibre draws the map, in the flavour's own colours, from OpenFreeMap's
// tiles of OpenStreetMap (free, and no key). It was chosen by timing it on the
// tablet: it holds the screen's full 90 frames a second while the map moves,
// where a 3D globe engine (Cesium) managed about 30.
const MAP_SITE = "https://tiles.openfreemap.org/";
// The same things through the server, for a display that can reach it but
// not the map's own site (desk_display/relay.py).
const MAP_RELAY = `${location.origin}/api/tiles/`;
const MAP_SITE_WAIT_MS = 3000;
// A map on a dashboard that has been out of view this long is let go, and
// made again when the dashboard comes back: each one holds a drawing surface
// on the graphics chip, and a tablet has only so many.
const MAP_LET_GO_MS = 30000;
const MARK_SHAPES = ["dot", "arrow", "square", "triangle"];

// Where this display gets the map from: the map's own site when it answers,
// which is quickest, and otherwise the server, which fetches it for us.
// Found out once for each page.
let mapWay = null;
function findMapWay() {
  mapWay ??= (async () => {
    try {
      const reply = await fetch(`${MAP_SITE}planet`, { signal: AbortSignal.timeout(MAP_SITE_WAIT_MS), credentials: "omit", referrerPolicy: "no-referrer" });
      if (reply.ok) return { land: { type: "vector", url: `${MAP_SITE}planet` }, letters: `${MAP_SITE}fonts/{fontstack}/{range}.pbf` };
    } catch {
      // No answer from the site: through the server, then.
    }
    const reply = await fetch(`${MAP_RELAY}planet`);
    if (!reply.ok) throw new Error("The map could not be reached");
    const sheet = await reply.json();
    return {
      land: {
        type: "vector",
        tiles: sheet.tiles.map((address) => address.replace(MAP_SITE, MAP_RELAY)),
        minzoom: sheet.minzoom,
        maxzoom: sheet.maxzoom,
        attribution: sheet.attribution,
      },
      letters: `${MAP_RELAY}fonts/{fontstack}/{range}.pbf`,
    };
  })();
  // A page that found neither tries again the next time a map is wanted.
  mapWay.catch(() => (mapWay = null));
  return mapWay;
}

let mapLibrary = null;
function loadMapLibrary() {
  mapLibrary ??= new Promise((resolve, reject) => {
    const sheet = element("link");
    sheet.rel = "stylesheet";
    sheet.href = "/client/vendor/maplibre-gl.css";
    const script = element("script");
    script.src = "/client/vendor/maplibre-gl.js";
    script.addEventListener("load", () => resolve(window.maplibregl));
    script.addEventListener("error", () => reject(new Error("The map library could not be loaded")));
    document.head.append(sheet, script);
  });
  return mapLibrary;
}

// One palette colour with some of another stirred in (0 none, 1 all).
function blend(from, into, share) {
  const parts = (colour) => (/^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour) ?? [0, "80", "80", "80"]).slice(1).map((part) => parseInt(part, 16));
  const a = parts(from);
  const b = parts(into);
  return `#${a.map((value, index) => Math.round(value + (b[index] - value) * share).toString(16).padStart(2, "0")).join("")}`;
}

// How the map is drawn: land, water, roads, borders and names, all in the
// flavour's colours and quiet, so that what a widget lays on top stands out.
// With `streets`, the roads are drawn brighter, the smaller streets appear a
// zoom sooner, roads carry their numbers (I-376) and, close in, their names,
// and neighbourhoods and landmarks are named as the map comes closer.
function mapStyle(way, streets = false) {
  const base = paletteColour("base");
  const text = paletteColour("text");
  const blue = paletteColour("blue");
  // A look may name the water's colour outright (palette.css), where the
  // usual wash of blue over its ground would be too loud.
  const named = getComputedStyle(document.documentElement).getPropertyValue("--map-water").trim();
  const water = named || blend(base, blue, 0.3);
  const road = (share) => blend(base, text, streets ? share * 1.9 : share);
  const wide = (small, large) => ["interpolate", ["exponential", 1.5], ["zoom"], 6, small, 14, large];
  const name = ["coalesce", ["get", "name_en"], ["get", "name"]];
  const names = { "text-color": paletteColour("subtext0"), "text-halo-color": base, "text-halo-width": 1.2 };
  return {
    version: 8,
    glyphs: way.letters,
    sources: {
      land: way.land,
      lines: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
      marks: { type: "geojson", data: { type: "FeatureCollection", features: [] } },
    },
    layers: [
      { id: "ground", type: "background", paint: { "background-color": base } },
      { id: "green", type: "fill", source: "land", "source-layer": "landcover", filter: ["in", ["get", "class"], ["literal", ["wood", "grass"]]], paint: { "fill-color": blend(base, paletteColour("green"), 0.07) } },
      { id: "parks", type: "fill", source: "land", "source-layer": "park", paint: { "fill-color": blend(base, paletteColour("green"), 0.1) } },
      { id: "water", type: "fill", source: "land", "source-layer": "water", paint: { "fill-color": water } },
      { id: "streams", type: "line", source: "land", "source-layer": "waterway", minzoom: 9, paint: { "line-color": water, "line-width": wide(0.5, 2) } },
      { id: "runways", type: "line", source: "land", "source-layer": "aeroway", minzoom: 9, filter: ["==", ["get", "class"], "runway"], paint: { "line-color": road(0.3), "line-width": wide(1, 12) } },
      { id: "small-roads", type: "line", source: "land", "source-layer": "transportation", minzoom: streets ? 10 : 11, filter: ["in", ["get", "class"], ["literal", ["minor", "service", "tertiary"]]], paint: { "line-color": road(0.1), "line-width": wide(0.3, 2) } },
      { id: "roads", type: "line", source: "land", "source-layer": "transportation", minzoom: 8, filter: ["in", ["get", "class"], ["literal", ["primary", "secondary"]]], paint: { "line-color": road(0.14), "line-width": wide(0.4, 3) } },
      { id: "main-roads", type: "line", source: "land", "source-layer": "transportation", filter: ["in", ["get", "class"], ["literal", ["motorway", "trunk"]]], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": road(0.2), "line-width": wide(0.6, 5) } },
      { id: "borders", type: "line", source: "land", "source-layer": "boundary", filter: ["<=", ["get", "admin_level"], 4], paint: { "line-color": road(0.3), "line-width": 1, "line-dasharray": [3, 2] } },
      { id: "water-names", type: "symbol", source: "land", "source-layer": "water_name", layout: { "text-field": name, "text-font": ["Noto Sans Italic"], "text-size": 12 }, paint: { ...names, "text-color": blend(blue, text, 0.3) } },
      { id: "river-names", type: "symbol", source: "land", "source-layer": "waterway", minzoom: 10, filter: ["==", ["get", "class"], "river"], layout: { "symbol-placement": "line", "text-field": name, "text-font": ["Noto Sans Italic"], "text-size": 12 }, paint: { ...names, "text-color": blend(blue, text, 0.3) } },
      { id: "towns", type: "symbol", source: "land", "source-layer": "place", minzoom: 8, filter: ["in", ["get", "class"], ["literal", ["town", "village", "suburb"]]], layout: { "text-field": name, "text-font": ["Noto Sans Regular"], "text-size": 12 }, paint: names },
      { id: "cities", type: "symbol", source: "land", "source-layer": "place", filter: ["==", ["get", "class"], "city"], layout: { "text-field": name, "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 4, 11, 12, 17] }, paint: { ...names, "text-color": text } },
      ...(streets
        ? [
            { id: "road-numbers", type: "symbol", source: "land", "source-layer": "transportation_name", minzoom: 8, filter: ["all", ["in", ["get", "class"], ["literal", ["motorway", "trunk", "primary"]]], ["has", "ref"]], layout: { "symbol-placement": "line", "symbol-spacing": 400, "text-field": ["get", "ref"], "text-font": ["Noto Sans Bold"], "text-size": 11 }, paint: { ...names, "text-color": blend(text, base, 0.15) } },
            { id: "street-names", type: "symbol", source: "land", "source-layer": "transportation_name", minzoom: 12, filter: ["in", ["get", "class"], ["literal", ["primary", "secondary", "tertiary", "minor"]]], layout: { "symbol-placement": "line", "text-field": name, "text-font": ["Noto Sans Regular"], "text-size": 11 }, paint: names },
            { id: "neighbourhoods", type: "symbol", source: "land", "source-layer": "place", minzoom: 11, filter: ["in", ["get", "class"], ["literal", ["neighbourhood", "hamlet", "quarter"]]], layout: { "text-field": name, "text-font": ["Noto Sans Regular"], "text-size": 11 }, paint: { ...names, "text-color": paletteColour("overlay1") } },
            { id: "landmarks", type: "symbol", source: "land", "source-layer": "poi", minzoom: 13, filter: ["all", ["has", "name"], ["<=", ["get", "rank"], 10], ["in", ["get", "class"], ["literal", ["stadium", "college", "hospital", "park", "attraction", "museum", "railway", "campsite", "zoo"]]]], layout: { "text-field": name, "text-font": ["Noto Sans Italic"], "text-size": 11 }, paint: { ...names, "text-color": paletteColour("overlay1") } },
          ]
        : []),
      { id: "kit-lines", type: "line", source: "lines", layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": ["get", "colour"], "line-width": ["get", "width"], "line-opacity": ["get", "opacity"] } },
      {
        id: "kit-marks",
        type: "symbol",
        source: "marks",
        layout: {
          "icon-image": ["get", "image"],
          "icon-size": ["get", "size"],
          "icon-rotate": ["get", "heading"],
          "icon-rotation-alignment": "map",
          "icon-allow-overlap": true,
          "icon-ignore-placement": true,
          "text-field": ["get", "label"],
          "text-font": ["Noto Sans Bold"],
          "text-size": 13,
          "text-variable-anchor": ["left", "right", "top", "bottom"],
          "text-radial-offset": 1,
          "text-optional": true,
        },
        paint: { "text-color": text, "text-halo-color": base, "text-halo-width": 1.6 },
      },
    ],
  };
}

// The picture for a mark of one shape and colour, drawn once per map.
function markPicture(shape, colour) {
  const size = 48;
  const canvas = element("canvas");
  canvas.width = canvas.height = size;
  const pen = canvas.getContext("2d");
  pen.fillStyle = colour;
  pen.strokeStyle = paletteColour("base");
  pen.lineWidth = 4;
  pen.lineJoin = "round";
  pen.beginPath();
  if (shape === "arrow") {
    // Points up, which a mark's heading then turns to the way it is going.
    pen.moveTo(24, 4);
    pen.lineTo(40, 42);
    pen.lineTo(24, 33);
    pen.lineTo(8, 42);
    pen.closePath();
  } else if (shape === "square") {
    pen.rect(13, 13, 22, 22);
  } else if (shape === "triangle") {
    // A warning sign: something is wrong here.
    pen.moveTo(24, 8);
    pen.lineTo(41, 38);
    pen.lineTo(7, 38);
    pen.closePath();
  } else {
    pen.arc(24, 24, 11, 0, Math.PI * 2);
  }
  pen.stroke();
  pen.fill();
  return pen.getImageData(0, 0, size, size);
}

// A ring round a place, as points for a line on a map: a range of so many miles.
function mapRing(latitude, longitude, miles, steps = 72) {
  const points = [];
  for (let step = 0; step <= steps; step += 1) {
    const angle = (step / steps) * Math.PI * 2;
    points.push([
      latitude + (Math.cos(angle) * miles) / 69,
      longitude + (Math.sin(angle) * miles) / (69 * Math.cos((latitude * Math.PI) / 180)),
    ]);
  }
  return points;
}

// Every map there is on this dashboard, so they can be let go and made again.
const liveMaps = new Set();
let mapsLetGo = null;
onScreenChange((arrived) => {
  clearTimeout(mapsLetGo);
  if (arrived) for (const held of liveMaps) held.build();
  else mapsLetGo = setTimeout(() => liveMaps.forEach((held) => held.letGo()), MAP_LET_GO_MS);
});

// How long what a finger read from a chart stays after the finger lifts.
const READING_STAYS_MS = 2500;

// A value as a finger reads it from a chart: as many places as its size needs.
function valueText(value, format) {
  if (format) return new Intl.NumberFormat([], format).format(value);
  const size = Math.abs(value);
  return new Intl.NumberFormat([], { maximumFractionDigits: size >= 100 ? 0 : size >= 10 ? 1 : size >= 1 ? 2 : 4 }).format(value);
}

// The moment at one point of a chart, said as fully as the chart's stretch
// needs: the hour within a day or two, the day within a season, the year
// beyond that.
function momentText(times, at) {
  const when = new Date(times[at] * 1000);
  const span = times.at(-1) - times[0];
  const step = times.length > 1 ? span / (times.length - 1) : 0;
  const say = (options) => new Intl.DateTimeFormat([], options).format(when);
  if (span > 100 * 86400) return say({ month: "short", day: "numeric", year: "numeric" });
  if (step >= 20 * 3600) return say({ weekday: "short", month: "short", day: "numeric" });
  if (span <= 36 * 3600) return say({ weekday: "short", hour: "numeric", minute: "2-digit" });
  return say({ month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

// ---- The scales of a chart ----
//
// Time is marked only at steps a clock or a calendar has, on the clock's own
// boundaries in the display's time zone: never every 100 minutes, never every
// second day. Each step says how much room one of its labels needs, and the
// smallest step whose labels fit is the one used.
//   [unit, how many of it, how its label is written, the px a label needs]
const TIME_STEPS = [
  ["minute", 1, "time", 72],
  ["minute", 5, "time", 72],
  ["minute", 15, "time", 72],
  ["minute", 30, "time", 72],
  ["hour", 1, "hour", 56],
  ["hour", 2, "hour", 56],
  ["hour", 3, "hour", 56],
  ["hour", 6, "hour", 56],
  ["hour", 12, "hour", 56],
  ["day", 1, "weekday", 56],
  ["day", 1, "date", 26],
  ["week", 1, "monthday", 56],
  ["month", 1, "month", 36],
  ["month", 3, "month", 36],
  ["year", 1, "year", 44],
  ["year", 2, "year", 44],
  ["year", 5, "year", 44],
  ["year", 10, "year", 44],
  ["year", 50, "year", 44],
];
const STEP_SECONDS = { minute: 60, hour: 3600, day: 86400, week: 7 * 86400, month: 30.44 * 86400, year: 365.25 * 86400 };
// How far apart two of the dates written under the scale must be to not
// touch: a day's ("Wed, Nov 25"), a month's ("Nov 2026"), a year's.
const CONTEXT_APART_PX = { minute: 96, hour: 96, day: 72, week: 44, month: 44 };

const sayTime = (options) => {
  const format = new Intl.DateTimeFormat([], options);
  return (at) => format.format(new Date(at * 1000));
};
const SAY = {
  time: sayTime({ hour: "numeric", minute: "2-digit" }),
  hour: sayTime({ hour: "numeric" }),
  weekdayName: sayTime({ weekday: "short" }),
  date: sayTime({ day: "numeric" }),
  monthday: sayTime({ month: "short", day: "numeric" }),
  month: sayTime({ month: "short" }),
  year: sayTime({ year: "numeric" }),
  monthYear: sayTime({ month: "short", year: "numeric" }),
  fullDay: sayTime({ weekday: "short", month: "short", day: "numeric" }),
  weekday: (at) => `${SAY.weekdayName(at)} ${SAY.date(at)}`,
};

// The day a week begins on where the display is: 0 is Sunday.
function weekStart() {
  try {
    const locale = new Intl.Locale(navigator.language);
    return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 7) % 7;
  } catch {
    return 0;
  }
}

// The step to mark `span` seconds with across `width` px. `atLeast` keeps it
// no finer than the data: a chart of days is never marked in hours.
function timeStep(span, width, atLeast = 0) {
  for (const step of TIME_STEPS) {
    const seconds = STEP_SECONDS[step[0]] * step[1];
    if (seconds >= atLeast * 0.99 && (width * seconds) / span >= step[3]) return step;
  }
  return TIME_STEPS.at(-1);
}

// Every moment between `from` and `to` that the step falls on, by the clock
// on the wall: so a day that gains or loses an hour is still marked at its
// own midnight.
function timeTicks(from, to, [unit, count]) {
  const start = new Date(from * 1000);
  const [year, month, day] = [start.getFullYear(), start.getMonth(), start.getDate()];
  const ticks = [];
  // Keeps a moment that is in range, and says whether to go on.
  const add = (date) => {
    const at = date.getTime() / 1000;
    if (at >= from && at <= to && at > (ticks.at(-1) ?? -Infinity)) ticks.push(at);
    return at <= to;
  };
  const MOST = 800;
  if (unit === "minute" || unit === "hour") {
    const minutes = unit === "hour" ? count * 60 : count;
    for (let days = 0, more = true; more && days < MOST; days += 1) {
      for (let minute = 0; minute < 1440 && more; minute += minutes) more = add(new Date(year, month, day + days, 0, minute));
    }
  } else if (unit === "day") {
    for (let days = 0; days < MOST && add(new Date(year, month, day + days)); days += 1);
  } else if (unit === "week") {
    const first = day - ((start.getDay() - weekStart() + 7) % 7);
    for (let weeks = 0; weeks < MOST && add(new Date(year, month, first + weeks * 7)); weeks += 1);
  } else if (unit === "month") {
    const first = month - (month % count);
    for (let steps = 0; steps < MOST && add(new Date(year, first + steps * count, 1)); steps += 1);
  } else {
    const first = year - (year % count);
    for (let steps = 0; steps < MOST && add(new Date(first + steps * count, 0, 1)); steps += 1);
  }
  return ticks;
}

// What is written at each mark. Under the first mark, and under each one
// where the day (or the month, or the year) changes, a second line says which
// it is: nobody should have to guess what day "2 PM" belongs to. `places`
// are the marks' distances from the left, `width` the scale's length.
function timeLabels(ticks, [unit, , style], places, width) {
  const labels = [];
  let group = null;
  let lastContext = -1;
  ticks.forEach((at, index) => {
    const date = new Date(at * 1000);
    let now = "";
    let context = null;
    if (unit === "minute" || unit === "hour") {
      now = date.toDateString();
      context = SAY.fullDay;
    } else if (unit === "day") {
      now = `${date.getFullYear()}-${date.getMonth()}`;
      context = index === 0 || date.getMonth() === 0 ? SAY.monthYear : SAY.month;
    } else if (unit === "week" || unit === "month") {
      now = String(date.getFullYear());
      context = SAY.year;
    }
    let label = SAY[style](at);
    if (context && now !== group) {
      // No room at the right-hand end; and two dates too close together
      // leave only the later, which is the one most of the chart is in.
      const apart = CONTEXT_APART_PX[unit];
      const room = width - places[index] >= apart / 2 || ticks.length === 1;
      if (room) {
        if (lastContext >= 0 && places[index] - places[lastContext] < apart) labels[lastContext] = labels[lastContext].split("\n")[0];
        label = `${label}\n${context(at)}`;
        lastContext = index;
      }
    }
    group = now;
    labels.push(label);
  });
  return labels;
}

// A unit short enough to write beside every number on the scale ("%", "°F",
// " h"). A longer one (" Mb/s") is written once, above the scale.
const besideNumbers = (unit) => (unit ?? "").trim().length > 0 && unit.trim().length <= 2;

// The numbers up the side: as many places as the gap between them needs, and
// thousands and millions said short.
function scaleNumbers(marks, format) {
  if (format) {
    const formatter = new Intl.NumberFormat([], format);
    return marks.map((value) => formatter.format(value));
  }
  const largest = Math.max(...marks.map(Math.abs), 0);
  const gap = marks.length > 1 ? Math.abs(marks[1] - marks[0]) : 1;
  const places = gap >= 1 || gap === 0 ? 0 : Math.min(4, Math.ceil(-Math.log10(gap) - 1e-9));
  const formatter = new Intl.NumberFormat([], largest >= 10000 ? { notation: "compact", maximumFractionDigits: 1 } : { minimumFractionDigits: places, maximumFractionDigits: places });
  return marks.map((value) => formatter.format(value));
}

// The period a bar is for, as a finger reads it: the day, or the hour of it.
function periodText(start, every) {
  if (every >= 28 * 86400) return SAY.monthYear(start);
  if (every >= 86400) return SAY.fullDay(start);
  return `${SAY.fullDay(start)}, ${SAY.time(start)}`;
}

// What one widget's kit remembers between drawings. `tile` is the widget's
// outer node, for notice().
function widgetKit(tile) {
  const numbers = new Map(); // key -> { node, value }
  const charts = new Map(); // key -> { node, plot, data, watcher }
  const maps = new Map(); // key -> { node, map, wanted, taps }

  // A number that rolls from its old value to its new one, digit by digit.
  // Call it with the same key each time the widget draws and put the node it
  // returns wherever the number belongs; the same node comes back every time,
  // which is what lets it animate.
  //   format  options for Intl.NumberFormat ({ style: "currency", currency: "USD" })
  //   prefix, suffix  text either side that does not animate
  //   flash   true to tint it green or red for a moment when it rises or falls
  function number(key, value, { format, prefix, suffix, flash = false } = {}) {
    let held = numbers.get(key);
    const fresh = !held;
    if (fresh) {
      held = { node: document.createElement("number-flow"), value: undefined };
      held.node.className = "kit-number";
      numbers.set(key, held);
    }
    const { node } = held;
    // For whoever reads the page: its digits are where its text is not.
    node.said = `${prefix ?? ""}${new Intl.NumberFormat([], format).format(value)}${suffix ?? ""}`;
    const show = () => {
      if (typeof node.update !== "function") {
        // The rolling-number element is not ready yet; plain text meanwhile.
        node.textContent = `${prefix ?? ""}${new Intl.NumberFormat([], format).format(value)}${suffix ?? ""}`;
        return;
      }
      node.format = format;
      node.numberPrefix = prefix;
      node.numberSuffix = suffix;
      node.update(value);
    };
    if (fresh) {
      show();
      customElements.whenDefined("number-flow").then(() => {
        node.textContent = "";
        show();
      });
    } else {
      // After the widget has put the node back on screen: a number changed
      // while off screen arrives without rolling.
      requestAnimationFrame(show);
    }
    if (flash && held.value !== undefined && value !== held.value) {
      const way = value > held.value ? "kit-up" : "kit-down";
      node.classList.remove("kit-up", "kit-down");
      node.classList.add(way);
      clearTimeout(held.fade);
      held.fade = setTimeout(() => node.classList.remove(way), FLASH_MS);
    }
    held.value = value;
    return node;
  }

  // A chart of values over time that fills the node it returns and updates in
  // place. Call it with the same key each time the widget draws.
  //   x       moments, in seconds since 1970, oldest first
  //   series  [{ values, colour, fill, label, unit, bars, dots }]: values line
  //           up with x; colour is a palette name or role ("green",
  //           "accent"); fill shades under the line; `label` names the line
  //           and every series must have one; `unit` is put after its values
  //           ("%", "°F", " mph"); `bars` draws a bar for each period (see
  //           `every`); `dots` marks each value, for a few separate things
  //           such as games
  //   measure what the numbers are, in a word or two ("Players", "Rank"),
  //           written above the scale. A chart must say what it measures:
  //           with a unit on its first series, or with this
  //   axes    true to show the scales in full (whenever the chart has room:
  //           always when maximised). Without it the chart still says where
  //           it starts and ends and its highest and lowest
  //   window  the stretch of time the chart covers, whatever data there is:
  //           "today" (midnight to midnight), "6h", "24h", "14d" (that long,
  //           ending now), or [from, to] in seconds. A stretch with no data
  //           shows as a gap. Left out, the chart covers its data
  //   every   the seconds each value covers (3600, 86400), where a value is a
  //           total or an average over a period that starts at its x. Needed
  //           for bars
  //   range   [lowest, highest] the scale must run between, where that is
  //           known ([0, 100] for a share); either may be null
  //   zero    true to keep zero on the scale
  //   format  Intl.NumberFormat options for the values
  // The scales are worked out here and are not the caller's to set: time is
  // marked at whole steps of the clock or the calendar (5, 15 or 30 minutes;
  // 1, 2, 3, 6 or 12 hours; a day, a week, a month, a year), with the date
  // under the first mark and wherever it changes; the unit is on the numbers;
  // and more than one line gets a legend.
  // Wherever the chart has room (a widget filling the screen, a page of
  // detail) a finger dragged across it, or a mouse over it, shows a line at
  // that moment with the time and each series' value there. Two fingers
  // spread on it look closer at a stretch of it (zoom.js), with the value
  // scale following what is in view; charts of one widget that cover the same
  // time go together. On a tile it does neither: there a touch scrolls the
  // tile or opens the widget.
  function chart(key, { x, series, axes = false, format, unit, measure, window: asked, range, every, zero = false }) {
    let held = charts.get(key);
    if (!held) {
      held = { node: element("div", "kit-chart"), plot: null };
      held.head = element("div", "kit-chart-head");
      held.box = element("div", "kit-chart-plot");
      held.foot = element("div", "kit-chart-foot");
      held.node.append(held.head, held.box, held.foot);
      charts.set(key, held);
      // Drawn once the node is on screen and has a size, and again when that changes.
      held.watcher = new ResizeObserver(() => draw(held));
      held.watcher.observe(held.box);
    }
    const bars = every > 0 && series.some((line) => line.bars);
    held.x = x;
    // A bar stands in the middle of the period it is for.
    held.data = [bars ? x.map((at) => at + every / 2) : x, ...series.map((line) => line.values)];
    Object.assign(held, { series, axes, format, measure, asked, range, every, zero, bars, unit: unit ?? series[0]?.unit });
    held.problem = unfit(held);
    keepZoom(held);
    held.node.zoomer ??= chartZoomer(held);
    if (held.shape !== shapeOf(held)) {
      held.plot?.destroy();
      held.plot = null;
    }
    showHead(held);
    if (held.plot) held.plot.setData(held.data);
    else draw(held);
    return held.node;
  }

  // Why a chart cannot be drawn as asked, if it cannot: one that does not
  // say what it shows is not drawn at all.
  function unfit(held) {
    if (held.series.some((line) => !line.label)) return "This chart is not drawn: every line on a chart needs a label";
    if (!held.measure && held.unit == null) return "This chart is not drawn: it must say what its numbers are, with a unit on its series or a measure";
    if (held.series.some((line) => line.bars) && !held.bars) return "This chart is not drawn: bars need `every`, the seconds each bar covers";
    return null;
  }

  // What would need the chart rebuilt, rather than given new data.
  function shapeOf(held) {
    const lines = held.series.map((line) => [line.colour, line.fill, line.label, line.unit, line.bars, line.dots]);
    return JSON.stringify([held.axes, held.bars, held.every, held.unit, held.measure, held.format, held.problem, lines]);
  }

  // Above the chart: what its numbers are, where the scale's own numbers do
  // not say, and which line is which.
  function showHead(held) {
    const parts = [];
    if (held.axes && !held.problem) {
      const unit = besideNumbers(held.unit) ? "" : (held.unit ?? "").trim();
      const title = [held.measure, unit && held.measure ? `(${unit})` : unit].filter(Boolean).join(" ");
      if (title) parts.push(element("span", "kit-chart-measure", title));
      if (held.series.length > 1) {
        const legend = element("span", "kit-chart-legend");
        for (const line of held.series) {
          const entry = element("span", "kit-chart-key");
          const mark = element("span", "kit-chart-mark");
          mark.style.background = paletteColour(line.colour ?? "accent");
          entry.append(mark, element("span", "", line.label));
          legend.append(entry);
        }
        parts.push(legend);
      }
    }
    held.head.replaceChildren(...parts);
    held.head.hidden = !parts.length;
    held.foot.hidden = held.axes || Boolean(held.problem);
  }

  // The stretch of time a chart was asked to cover, as [from, to], if it was.
  function windowOf(held) {
    const { asked } = held;
    if (Array.isArray(asked) && asked.length === 2) return asked;
    const now = new Date();
    const midnight = (days) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + days).getTime() / 1000;
    if (asked === "today") return [midnight(0), midnight(1)];
    const [, count, unit] = /^(\d+)([hd])$/.exec(asked ?? "") ?? [];
    if (!count) return null;
    // Bars of whole days cover whole days, today's included.
    if (unit === "d" && held.bars && held.every >= 86400) return [midnight(1 - Number(count)), midnight(1)];
    return [now.getTime() / 1000 - Number(count) * (unit === "h" ? 3600 : 86400), now.getTime() / 1000];
  }

  const timeRange = (held, from, to) => held.zoom ?? wholeRange(held, from, to);

  // All the time a chart covers, however little of it is in view.
  function wholeRange(held, from = held.data[0][0], to = held.data[0].at(-1)) {
    const asked = windowOf(held);
    if (asked) return asked;
    if (from == null || to == null) return [Date.now() / 1000 - 3600, Date.now() / 1000];
    if (held.bars) return [from - held.every / 2, to + held.every / 2];
    return from === to ? [from - 1800, to + 1800] : [from, to];
  }

  // The scale's ends: what the chart library would choose (a little room
  // either side of the values, on round numbers), unless the caller knows.
  function valueRange(held, low, high) {
    const [wantLow, wantHigh] = held.range ?? [];
    if (low == null || high == null) {
      // Nothing to show yet: an honest empty scale, not an invented one.
      low = wantLow ?? 0;
      high = wantHigh ?? low + 1;
    } else {
      if (held.bars || held.zero) [low, high] = [Math.min(low, 0), Math.max(high, 0)];
      // Every value the same: a scale one wide around it, not an invented hundred.
      if (low === high) [low, high] = low === 0 ? [0, 1] : [low - Math.abs(low) * 0.1, high + Math.abs(high) * 0.1];
      else [low, high] = held.Plot.rangeNum(low, high, 0.1, true);
    }
    return [wantLow ?? low, wantHigh ?? high];
  }

  // Where the time scale is marked, and what is written at each mark.
  function timeMarks(held, plot, from, to) {
    const width = plot.bbox.width / devicePixelRatio || held.box.clientWidth;
    const step = timeStep(to - from, width, held.bars ? held.every : 0);
    // A bar's label goes under its middle.
    const shift = held.bars ? held.every / 2 : 0;
    const ticks = timeTicks(from, to, step).filter((at) => at + shift <= to);
    const places = ticks.map((at) => ((at + shift - from) / (to - from)) * width);
    const labels = timeLabels(ticks, step, places, width);
    held.labels = new Map(ticks.map((at, index) => [at + shift, labels[index]]));
    held.node.dataset.marks = ticks.length;
    return ticks.map((at) => at + shift);
  }

  // Room for the longest number on the value scale, and no less than the
  // date under the first mark of the time scale needs.
  function sideRoom(plot, values, at, cycle) {
    const side = plot.axes[at];
    if (cycle > 1) return side._size;
    const longest = (values ?? []).reduce((most, text) => (text.length > most.length ? text : most), "");
    plot.ctx.font = side.font[0];
    return Math.max(46, Math.ceil(plot.ctx.measureText(longest).width / devicePixelRatio) + 14);
  }

  // On a tile there is no room for scales, but a chart still says where it
  // starts and ends and what its top and bottom are.
  function showEnds(held) {
    const { plot, ends } = held;
    if (!ends || !plot) return;
    const { min: from, max: to } = plot.scales.x;
    const { min: low, max: high } = plot.scales.y;
    if (from == null || low == null) return;
    const when = to - from <= 36 * 3600 ? SAY.time : to - from <= 300 * 86400 ? SAY.monthday : SAY.monthYear;
    const unit = held.unit ?? "";
    ends.from.textContent = when(from);
    ends.to.textContent = when(to);
    ends.high.textContent = `${valueText(high, held.format)}${unit}`;
    ends.low.textContent = `${valueText(low, held.format)}${unit}`;
  }

  async function draw(held) {
    const { clientWidth: width, clientHeight: height } = held.box;
    if (!width || !height) return;
    if (held.plot) return held.plot.setSize({ width, height });
    if (held.building) return;
    held.building = true;
    try {
      held.shape = shapeOf(held);
      held.box.replaceChildren();
      held.reading?.remove();
      held.reading = null;
      held.ends = null;
      held.node.dataset.scales = held.axes ? "full" : "ends";
      if (held.problem) {
        held.node.dataset.problem = held.problem;
        held.box.append(element("div", "message", held.problem));
        return;
      }
      delete held.node.dataset.problem;
      const Plot = await loadChartLibrary();
      held.Plot = Plot;
      const muted = paletteColour("muted");
      const grid = { stroke: paletteColour("line"), width: 1 };
      // The numbers along a chart's edges are drawn on a canvas, which takes
      // its face by name: the one the look in force sets everything in.
      const face = getComputedStyle(document.documentElement).getPropertyValue("--font").trim() || "Inter, system-ui, sans-serif";
      const axis = { stroke: muted, grid, ticks: { show: false }, font: `12px ${face}` };
      const timeAxis = {
        ...axis,
        size: 50,
        // Bars mark their own places; lines down through them only clutter.
        grid: held.bars ? { show: false } : grid,
        splits: (plot, at, from, to) => timeMarks(held, plot, from, to),
        values: (plot, marks) => marks.map((mark) => held.labels?.get(mark) ?? ""),
      };
      const valueAxis = {
        ...axis,
        size: sideRoom,
        values: (plot, marks) => scaleNumbers(marks, held.format).map((text) => (besideNumbers(held.unit) ? `${text}${held.unit}` : text)),
      };
      // Read with a finger wherever there is room, which a tile has not.
      const read = !held.node.closest(".widget:not(.maximized)");
      const colours = held.series.map((line) => paletteColour(line.colour ?? "accent"));
      const hooks = { draw: [() => (showEnds(held), showZoom(held))] };
      if (read) hooks.setCursor = [() => showReading(held)];
      held.plot = new Plot(
        {
          width: held.box.clientWidth,
          height: held.box.clientHeight,
          legend: { show: false },
          cursor: read
            ? { show: true, y: false, drag: { x: false, y: false }, points: { size: 11, width: 2, fill: (plot, at) => colours[at - 1], stroke: paletteColour("surface") } }
            : { show: false },
          hooks,
          padding: held.axes ? [10, 30, 0, 0] : [4, 0, 4, 0],
          scales: {
            x: { time: true, range: (plot, from, to) => timeRange(held, from, to) },
            y: { range: (plot, low, high) => valueRange(held, low, high) },
          },
          axes: held.axes ? [timeAxis, valueAxis] : [{ show: false }, { show: false }],
          series: [
            {},
            ...held.series.map((line, at) => {
              const colour = colours[at];
              const drawn = { label: line.label, stroke: colour, width: 2, points: { show: line.dots === true, size: 7, fill: colour }, fill: line.fill ? faint(colour) : undefined };
              if (held.bars && line.bars) Object.assign(drawn, { width: 0, fill: faint(colour, 0.75), points: { show: false }, paths: Plot.paths.bars({ size: [0.72, 120], align: 0 }) });
              return drawn;
            }),
          ],
        },
        held.data,
        held.box
      );
      if (!held.axes) {
        held.ends = { from: element("span"), to: element("span"), high: element("span", "kit-chart-end high"), low: element("span", "kit-chart-end low") };
        held.foot.replaceChildren(held.ends.from, held.ends.to);
        held.box.append(held.ends.high, held.ends.low);
        showEnds(held);
      }
      if (read) readByFinger(held);
    } catch (error) {
      held.box.replaceChildren(element("div", "message", error.message));
    } finally {
      held.building = false;
    }
  }

  // A finger on the chart moves its line to that moment, and goes on moving
  // it for as long as it stays down. (The chart library follows a mouse by
  // itself, but hears nothing from a finger that is dragged.) Up and down is
  // left to the page, so the widget still scrolls from here.
  function readByFinger(held) {
    const { over } = held.plot;
    held.reading = element("div", "kit-chart-reading");
    held.reading.hidden = true;
    held.node.append(held.reading);
    over.style.touchAction = "pan-y";
    const moveTo = (event) => {
      const box = over.getBoundingClientRect();
      held.plot.setCursor({ left: Math.max(0, Math.min(event.clientX - box.left, box.width)), top: box.height / 2 });
    };
    over.addEventListener("pointerdown", (event) => {
      if (event.pointerType === "mouse") return;
      clearTimeout(held.letGo);
      over.setPointerCapture(event.pointerId);
      moveTo(event);
    });
    over.addEventListener("pointermove", (event) => {
      if (event.pointerType !== "mouse" && over.hasPointerCapture(event.pointerId) && !hand.pinched()) moveTo(event);
    });
    // What was read stays a moment after the finger lifts.
    const lift = (event) => {
      if (event.pointerType === "mouse") return;
      clearTimeout(held.letGo);
      held.letGo = setTimeout(() => held.plot?.setCursor({ left: -10, top: -10 }), READING_STAYS_MS);
    };
    over.addEventListener("pointerup", lift);
    over.addEventListener("pointercancel", lift);
    const hand = zoomGestures(over, {
      change: ({ by, x, dx }) => {
        if (!canZoom(held)) return;
        const [from, to] = inView(held);
        const width = over.clientWidth || 1;
        const span = Math.max((to - from) / by, leastSpan(held));
        const start = from + (x / width) * (to - from - span) - (dx / width) * span;
        held.plot.setCursor({ left: -10, top: -10 });
        zoomTo(held, [start, start + span], false);
      },
      nearer: ({ x }) => {
        if (!canZoom(held)) return;
        const [from, to] = inView(held);
        zoomAbout(held, from + (x / (over.clientWidth || 1)) * (to - from), ZOOM_STEP);
      },
      slides: () => Boolean(held.zoom),
    });
  }

  // ---- Looking closer at a chart ----
  //
  // `held.zoom` is the stretch in view, [from, to] in seconds, or null for
  // the whole. Everything that moves it goes through zoomTo.

  const inView = (held) => held.zoom ?? wholeRange(held);

  // The shortest stretch worth looking at: a few of the values.
  function leastSpan(held) {
    const times = held.data[0];
    return Math.max(held.bars ? held.every * 3 : ((times.at(-1) - times[0]) / (times.length - 1)) * 4, 60);
  }

  function canZoom(held) {
    if (!held.plot || !held.reading || held.data[0].length < 7) return false;
    const [from, to] = wholeRange(held);
    return leastSpan(held) < (to - from) * 0.9;
  }

  const sameWhole = (one, other) => {
    const [a, b] = [wholeRange(one), wholeRange(other)];
    return Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) < (a[1] - a[0]) * 0.02;
  };

  // Show a stretch on a chart, and on those beside it of the same time.
  function zoomTo(held, [from, to], gently = true) {
    const whole = wholeRange(held);
    const length = whole[1] - whole[0];
    const span = between(to - from, leastSpan(held), length);
    const start = between((from + to - span) / 2, whole[0], whole[1] - span);
    const wanted = span > length * 0.985 ? null : [start, start + span];
    for (const one of charts.values()) {
      if (one !== held && !(one.plot && one.node.isConnected && canZoom(one) && sameWhole(one, held))) continue;
      one.settle?.();
      const put = (range) => {
        one.zoom = range;
        const [min, max] = range ?? wholeRange(one);
        one.plot?.setScale("x", { min, max });
      };
      if (gently) one.settle = glide(inView(one), wanted ?? whole, (range) => put(range[0] === (wanted ?? whole)[0] && range[1] === (wanted ?? whole)[1] ? wanted : range));
      else put(wanted);
    }
    return wanted;
  }

  function zoomAbout(held, at, by) {
    const [from, to] = inView(held);
    const span = Math.max((to - from) / by, leastSpan(held));
    const share = between((at - from) / (to - from), 0, 1);
    return zoomTo(held, [at - share * span, at + (1 - share) * span]);
  }

  // New data under a chart that is near: the same stretch stays in view, the
  // latest stays the latest, and a chart of another stretch altogether (a
  // month picked in place of a day) starts whole.
  function keepZoom(held) {
    const { whole: before, zoom } = held;
    const whole = wholeRange(held);
    held.whole = whole;
    if (!zoom || !before) return;
    const [was, length] = [before[1] - before[0], whole[1] - whole[0]];
    if (Math.abs(length - was) > was * 0.1 || Math.abs(whole[0] - before[0]) > was * 0.25) {
      held.settle?.();
      held.zoom = null;
      return;
    }
    const span = Math.min(zoom[1] - zoom[0], length);
    const last = before[1] - zoom[1] < span * 0.02;
    const start = last ? whole[1] - span : between(zoom[0], whole[0], whole[1] - span);
    held.zoom = [start, start + span];
  }

  function showZoom(held) {
    if (!held.reading) return;
    if (!held.zoom) return held.controls?.hide();
    held.controls ??= zoomControls(held.box, {
      onWhole: () => zoomTo(held, wholeRange(held)),
      onSlide: (share) => {
        const [whole, [from, to]] = [wholeRange(held), inView(held)];
        const start = whole[0] + share * (whole[1] - whole[0]);
        zoomTo(held, [start, start + to - from], false);
      },
    });
    const { over } = held.plot;
    const [whole, [from, to]] = [wholeRange(held), held.zoom];
    const length = whole[1] - whole[0];
    held.controls.show({ left: over.offsetLeft, top: over.offsetTop + over.offsetHeight, width: over.offsetWidth, from: (from - whole[0]) / length, share: (to - from) / length });
  }

  // How Clank reaches a chart (see zoom.js).
  function chartZoomer(held) {
    const name = () => held.measure || held.series.map((line) => line.label).join(", ");
    // What the lines come to over a stretch, for him to speak from.
    const comesTo = ([from, to]) => {
      const times = held.data[0];
      const text = (value, line) => `${valueText(value, held.format)}${line.unit ?? held.unit ?? ""}`;
      return held.series
        .slice(0, 4)
        .map((line) => {
          const values = line.values.filter((value, at) => typeof value === "number" && times[at] >= from && times[at] <= to);
          if (!values.length) return `${line.label}: nothing recorded`;
          const [low, high] = [values.reduce((a, b) => Math.min(a, b)), values.reduce((a, b) => Math.max(a, b))];
          return `${line.label}: first ${text(values[0], line)}, last ${text(values.at(-1), line)}, lowest ${text(low, line)}, highest ${text(high, line)}`;
        })
        .join("; ");
    };
    const says = (range) => `"${name()}" now shows ${stretchText(...(range ?? wholeRange(held)))}${range ? "" : ", all it covers"}. In view, ${comesTo(range ?? wholeRange(held))}.`;
    return {
      name,
      can: () => canZoom(held),
      state: () => ({ covers: stretchText(...wholeRange(held)), ...(held.zoom ? { shows: stretchText(...held.zoom) } : {}) }),
      act({ move, start, end }) {
        const whole = wholeRange(held);
        const [from, to] = inView(held);
        const span = to - from;
        if (move === "whole") return says(zoomTo(held, whole));
        if (move === "in") {
          if (span < leastSpan(held) * 1.02) throw new Error("That is as close as this chart goes.");
          // About the present, which a forecast begins with and a history
          // ends with, else the middle.
          const now = Date.now() / 1000;
          const nowIn = !held.zoom && now > from - span * 0.02 && now < to + span * 0.02;
          return says(zoomAbout(held, nowIn ? between(now, from, to) : (from + to) / 2, ZOOM_STEP));
        }
        if (!held.zoom && move !== "to") throw new Error("All of it is showing already.");
        if (move === "out") return says(zoomTo(held, [from - (span * (ZOOM_STEP - 1)) / 2, to + (span * (ZOOM_STEP - 1)) / 2]));
        if (move === "earlier" || move === "later") {
          if (move === "earlier" ? from - whole[0] < span * 0.01 : whole[1] - to < span * 0.01) throw new Error(`That is as ${move === "earlier" ? "early" : "late"} as it goes.`);
          const by = span * (move === "earlier" ? -0.7 : 0.7);
          return says(zoomTo(held, [from + by, to + by]));
        }
        // A day, month or year by itself is all of it; a time by itself is
        // from then on.
        const wanted = [zoomMoment(start) ?? whole[0], (end ? zoomMoment(end, true) : /:/.test(start) ? null : zoomMoment(start, true)) ?? whole[1]];
        if (zoomMoment(start) === null && zoomMoment(end) === null) throw new Error("This chart is over time: say which stretch of it, as dates.");
        if (wanted[0] >= whole[1] || wanted[1] <= whole[0] || wanted[1] <= wanted[0]) throw new Error(`This chart only covers ${stretchText(...whole)}.`);
        return says(zoomTo(held, [Math.max(wanted[0], whole[0]), Math.min(wanted[1], whole[1])]));
      },
    };
  }

  // The time under the line and each series' value there, beside the line.
  function showReading(held) {
    const { plot, reading } = held;
    if (!reading) return;
    const at = plot.cursor.idx;
    if (at === null || at === undefined || plot.cursor.left < 0) {
      reading.hidden = true;
      return;
    }
    const times = plot.data[0];
    const rows = held.series
      .map((line, index) => ({ line, value: plot.data[index + 1][at], colour: paletteColour(line.colour ?? "accent") }))
      .filter((row) => typeof row.value === "number");
    reading.replaceChildren(element("div", "kit-chart-when", held.bars ? periodText(held.x[at], held.every) : momentText(times, at)));
    for (const { line, value, colour } of rows) {
      const row = element("div", "kit-chart-value");
      const mark = element("span", "kit-chart-mark");
      mark.style.background = colour;
      row.append(mark, element("span", "", line.label ?? ""), element("strong", "", `${valueText(value, held.format)}${line.unit ?? ""}`));
      reading.append(row);
    }
    reading.hidden = false;
    // Beside the line, on whichever side has the room.
    const left = plot.over.offsetLeft + plot.cursor.left;
    const roomRight = held.node.clientWidth - left;
    reading.style.left = roomRight > reading.offsetWidth + 24 ? `${left + 14}px` : `${Math.max(left - reading.offsetWidth - 14, 0)}px`;
  }

  // A real map that fills the node it returns, with the widget's own lines
  // and marks on it. Call it with the same key each time the widget draws:
  // the map stays, and only what is on it changes.
  //   bounds   [[south, west], [north, east]]: the area to show. Or
  //   center   [latitude, longitude], with `zoom` (10 a county, 13 a town).
  //            Left out, the map fits whatever is drawn on it.
  //   lines    [{ points: [[latitude, longitude], ...], colour, width, opacity }]
  //   marks    [{ id, lat, lon, shape, colour, heading, label, size, onTap }]:
  //            shape is "dot", "arrow" (turned to `heading`, degrees from
  //            north), "square" or "triangle" (a warning); colour is a palette name or role; onTap is
  //            called when the mark is pressed
  //   look     [lat, lon] or [lat, lon, zoom]: a place to go to, each time it
  //            changes (the boat just picked); left out, the map keeps to
  //            its own view
  //   moves    true to let a finger drag and pinch the map. Only for a widget
  //            that fills the screen: on a tile it would swallow the swipe
  //            between dashboards.
  //   streets  true to draw the roads brighter, with their numbers and, close
  //            in, the names of streets. Chosen when the map is made.
  // Names that would land on each other are left out by the map itself.
  function map(key, options = {}) {
    let held = maps.get(key);
    if (!held) {
      held = { node: element("div", "kit-map"), map: null, taps: new Map(), building: false, view: null };
      held.build = () => buildMap(held);
      held.letGo = () => {
        held.map?.remove();
        held.map = null;
        held.ready = false;
        held.view = null;
        held.fitted = false;
        held.touched = false;
        held.look = null;
      };
      // Made once the node is on screen and has a size.
      held.watcher = new ResizeObserver(() => held.build());
      held.watcher.observe(held.node);
      maps.set(key, held);
      liveMaps.add(held);
      held.node.zoomer = mapZoomer(held);
    }
    held.wanted = options;
    if (held.map) fillMap(held);
    else held.build();
    return held.node;
  }

  async function buildMap(held) {
    if (held.map || held.building || !isOnScreen() || !held.node.clientWidth || !held.node.clientHeight) return;
    held.building = true;
    try {
      const [library, way] = await Promise.all([loadMapLibrary(), findMapWay()]);
      if (!isOnScreen() || !held.node.isConnected) return;
      const moves = held.wanted.moves === true;
      const made = new library.Map({
        container: held.node,
        style: mapStyle(way, held.wanted.streets === true),
        interactive: moves,
        attributionControl: false,
        dragRotate: false,
        pitchWithRotate: false,
        fadeDuration: 0,
        ...startingView(held.wanted),
      });
      // The credit the map's makers ask for, folded into its small button.
      made.addControl(new library.AttributionControl({ compact: true }));
      const fold = () => held.node.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
      made.once("load", fold);
      made.once("idle", fold);
      if (moves) made.touchZoomRotate.disableRotation();
      made.on("styleimagemissing", (event) => {
        const [shape, name] = event.id.split(":");
        if (MARK_SHAPES.includes(shape) && !made.hasImage(event.id)) made.addImage(event.id, markPicture(shape, paletteColour(name)), { pixelRatio: 2 });
      });
      // A press lands on the nearest mark within a finger's width of it.
      made.on("click", (event) => {
        const reach = 24;
        const { x, y } = event.point;
        const near = made.queryRenderedFeatures([[x - reach, y - reach], [x + reach, y + reach]], { layers: ["kit-marks"] });
        let best = null;
        for (const feature of near) {
          const at = made.project(feature.geometry.coordinates);
          const distance = Math.hypot(at.x - x, at.y - y);
          if (!best || distance < best.distance) best = { id: feature.properties.id, distance };
        }
        if (best) held.taps.get(String(best.id))?.();
      });
      // Once a finger has moved the map it stays where the person put it,
      // whatever view later updates ask for.
      made.on("movestart", (event) => {
        if (event.originalEvent) held.touched = true;
      });
      held.map = made;
      made.once("load", () => {
        if (held.map !== made) return;
        held.ready = true;
        fillMap(held);
      });
    } catch (error) {
      // The library's own account of a screen that cannot draw is pages long.
      const plain = /webgl/i.test(error.message) ? "This screen cannot draw maps" : error.message;
      held.node.replaceChildren(element("div", "message", plain.slice(0, 120)));
    } finally {
      held.building = false;
    }
  }

  // How Clank reaches a map (see zoom.js): nearer, further, and back to its
  // own view.
  function mapZoomer(held) {
    return {
      name: () => "map",
      can: () => Boolean(held.ready && held.wanted.moves === true),
      state: () => ({ covers: "a map" }),
      act({ move }) {
        if (move === "whole") {
          held.touched = false;
          held.view = null;
          held.fitted = false;
          fillMap(held);
          return "The map is back at its own view.";
        }
        if (move !== "in" && move !== "out") throw new Error("This map can only be taken nearer, further or back to its own view.");
        if (held.map.getZoom() >= held.map.getMaxZoom() - 0.1 && move === "in") throw new Error("That is as close as the map goes.");
        held.touched = true;
        held.map.easeTo({ zoom: held.map.getZoom() + (move === "in" ? 1.3 : -1.3), duration: ZOOM_GLIDE_MS });
        return `The map is ${move === "in" ? "nearer" : "further out"}.`;
      },
    };
  }

  function startingView({ bounds, center, zoom }) {
    if (bounds) return { bounds: [[bounds[0][1], bounds[0][0]], [bounds[1][1], bounds[1][0]]], fitBoundsOptions: { padding: 24 } };
    if (center) return { center: [center[1], center[0]], zoom: zoom ?? 10 };
    return { center: [0, 20], zoom: 1 };
  }

  // Put the widget's lines and marks on the map, and move to its view if that
  // has changed. A view the person has dragged or pinched to is left alone.
  function fillMap(held) {
    const { map: made, wanted } = held;
    if (!held.ready) return;
    const lines = (wanted.lines ?? []).filter((line) => Array.isArray(line.points) && line.points.length > 1);
    const marks = (wanted.marks ?? []).filter((mark) => Number.isFinite(mark.lat) && Number.isFinite(mark.lon));
    made.getSource("lines")?.setData({
      type: "FeatureCollection",
      features: lines.map((line) => ({
        type: "Feature",
        geometry: { type: "LineString", coordinates: line.points.map(([lat, lon]) => [lon, lat]) },
        properties: { colour: paletteColour(line.colour ?? "accent"), width: line.width ?? 3, opacity: line.opacity ?? 1 },
      })),
    });
    held.taps = new Map(marks.filter((mark) => typeof mark.onTap === "function").map((mark) => [String(mark.id), mark.onTap]));
    made.getSource("marks")?.setData({
      type: "FeatureCollection",
      features: marks.map((mark) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: [mark.lon, mark.lat] },
        properties: {
          id: String(mark.id ?? ""),
          image: `${MARK_SHAPES.includes(mark.shape) ? mark.shape : "dot"}:${String(mark.colour ?? "accent").replace(/[^a-z0-9]/g, "")}`,
          heading: Number.isFinite(mark.heading) ? mark.heading : 0,
          size: mark.size ?? 1,
          label: mark.label ?? "",
        },
      })),
    });
    // A place the widget wants looked at (the boat just picked) is gone to
    // whenever it changes, wherever the map has been dragged; with none any
    // more, the map goes back to its own view.
    const look = Array.isArray(wanted.look) && wanted.look.every(Number.isFinite) ? JSON.stringify(wanted.look) : "";
    if (look !== (held.look ?? "")) {
      held.look = look;
      held.touched = Boolean(look);
      held.view = null;
      if (look) {
        const [latitude, longitude, zoom = 11] = wanted.look;
        return made.easeTo({ center: [longitude, latitude], zoom: Math.max(made.getZoom(), zoom), duration: 500 });
      }
    }
    if (held.touched) return;
    const view = JSON.stringify([wanted.bounds, wanted.center, wanted.zoom]);
    const fitted = !wanted.bounds && !wanted.center;
    if (held.view === view && !(fitted && !held.fitted)) return;
    held.view = view;
    if (wanted.bounds || wanted.center) {
      const { bounds, fitBoundsOptions, center, zoom } = startingView(wanted);
      if (bounds) made.fitBounds(bounds, { ...fitBoundsOptions, animate: false });
      else made.jumpTo({ center, zoom });
      return;
    }
    // No view asked for: show everything drawn, once there is something.
    const points = [...lines.flatMap((line) => line.points), ...marks.map((mark) => [mark.lat, mark.lon])];
    if (!points.length) return;
    held.fitted = true;
    const lats = points.map(([lat]) => lat);
    const lons = points.map(([, lon]) => lon);
    // The margin gives way on a short tile, where a full one would leave no map.
    const box = made.getContainer();
    const padding = Math.min(48, Math.min(box.clientWidth, box.clientHeight) * 0.22);
    made.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding, maxZoom: 13, animate: false });
  }

  // A brief glow around the whole widget, for the moment something happened
  // that is worth a glance: a score, a new message, a limit crossed. Not for
  // every refresh.
  function notice() {
    tile.classList.remove("noticed");
    requestAnimationFrame(() => tile.classList.add("noticed"));
  }

  function discard() {
    for (const held of charts.values()) {
      held.watcher.disconnect();
      held.settle?.();
      held.plot?.destroy();
    }
    for (const held of maps.values()) {
      held.watcher.disconnect();
      held.letGo();
      liveMaps.delete(held);
    }
  }

  // What on this widget's maps answers a press, for a drawing to count and try.
  const mapTaps = () => [...maps.values()].flatMap((held) => [...held.taps.values()]);

  // The same by name, for Clank to press one.
  const mapMarks = () =>
    [...maps.values()]
      .filter((held) => held.node.offsetParent)
      .flatMap((held) => (held.wanted?.marks ?? []).filter((mark) => typeof mark.onTap === "function").map((mark) => ({ label: String(mark.label || mark.id), press: mark.onTap })));

  return { number, chart, map, mapTaps, mapMarks, notice, discard };
}
