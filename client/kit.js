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
//   chart(key, data)             a time chart that updates in place
//   notice()                     a brief glow around the widget: something happened
//   map(key, options)            a real map, with lines and marks laid on it
//
// The libraries behind them are kept in client/vendor/ and served from here,
// so the display depends on no other site: NumberFlow (rolling numbers), uPlot
// (charts), MapLibre (maps), Lucide (icons) and the Inter typeface. The one
// thing fetched from elsewhere is the map itself, which nobody can keep a copy
// of: see MAP_TILES. docs/clank-playbook.md says when to use what.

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
function faint(colour) {
  const hex = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour);
  return hex ? `rgba(${hex.slice(1).map((part) => parseInt(part, 16)).join(", ")}, 0.16)` : undefined;
}

// ---- Maps ----
//
// MapLibre draws the map, in the flavour's own colours, from OpenFreeMap's
// tiles of OpenStreetMap (free, and no key). It was chosen by timing it on the
// tablet: it holds the screen's full 90 frames a second while the map moves,
// where a 3D globe engine (Cesium) managed about 30.
const MAP_TILES = "https://tiles.openfreemap.org/planet";
const MAP_LETTERS = "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf";
// A map on a dashboard that has been out of view this long is let go, and
// made again when the dashboard comes back: each one holds a drawing surface
// on the graphics chip, and a tablet has only so many.
const MAP_LET_GO_MS = 30000;
const MARK_SHAPES = ["dot", "arrow", "square", "triangle"];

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
function mapStyle() {
  const base = paletteColour("base");
  const text = paletteColour("text");
  const blue = paletteColour("blue");
  const water = blend(base, blue, 0.3);
  const road = (share) => blend(base, text, share);
  const wide = (small, large) => ["interpolate", ["exponential", 1.5], ["zoom"], 6, small, 14, large];
  const name = ["coalesce", ["get", "name_en"], ["get", "name"]];
  const names = { "text-color": paletteColour("subtext0"), "text-halo-color": base, "text-halo-width": 1.2 };
  return {
    version: 8,
    glyphs: MAP_LETTERS,
    sources: {
      land: { type: "vector", url: MAP_TILES },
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
      { id: "small-roads", type: "line", source: "land", "source-layer": "transportation", minzoom: 11, filter: ["in", ["get", "class"], ["literal", ["minor", "service", "tertiary"]]], paint: { "line-color": road(0.1), "line-width": wide(0.3, 2) } },
      { id: "roads", type: "line", source: "land", "source-layer": "transportation", minzoom: 8, filter: ["in", ["get", "class"], ["literal", ["primary", "secondary"]]], paint: { "line-color": road(0.14), "line-width": wide(0.4, 3) } },
      { id: "main-roads", type: "line", source: "land", "source-layer": "transportation", filter: ["in", ["get", "class"], ["literal", ["motorway", "trunk"]]], layout: { "line-cap": "round", "line-join": "round" }, paint: { "line-color": road(0.2), "line-width": wide(0.6, 5) } },
      { id: "borders", type: "line", source: "land", "source-layer": "boundary", filter: ["<=", ["get", "admin_level"], 4], paint: { "line-color": road(0.3), "line-width": 1, "line-dasharray": [3, 2] } },
      { id: "water-names", type: "symbol", source: "land", "source-layer": "water_name", layout: { "text-field": name, "text-font": ["Noto Sans Italic"], "text-size": 12 }, paint: { ...names, "text-color": blend(blue, text, 0.3) } },
      { id: "river-names", type: "symbol", source: "land", "source-layer": "waterway", minzoom: 10, filter: ["==", ["get", "class"], "river"], layout: { "symbol-placement": "line", "text-field": name, "text-font": ["Noto Sans Italic"], "text-size": 12 }, paint: { ...names, "text-color": blend(blue, text, 0.3) } },
      { id: "towns", type: "symbol", source: "land", "source-layer": "place", minzoom: 8, filter: ["in", ["get", "class"], ["literal", ["town", "village", "suburb"]]], layout: { "text-field": name, "text-font": ["Noto Sans Regular"], "text-size": 12 }, paint: names },
      { id: "cities", type: "symbol", source: "land", "source-layer": "place", filter: ["==", ["get", "class"], "city"], layout: { "text-field": name, "text-font": ["Noto Sans Bold"], "text-size": ["interpolate", ["linear"], ["zoom"], 4, 11, 12, 17] }, paint: { ...names, "text-color": text } },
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
  //   series  [{ values, colour, fill, label }]: values line up with x; colour
  //           is a palette name or role ("green", "accent"); fill shades under
  //           the line
  //           `unit` is put after its value where a finger reads it (" %")
  //   axes    true to show the time and value scales (worth it when maximised)
  //   format  Intl.NumberFormat options for the values a finger reads
  // Wherever the chart has room (a widget filling the screen, a page of
  // detail) a finger dragged across it, or a mouse over it, shows a line at
  // that moment with the time and each series' value there. On a tile it does
  // not: there a touch scrolls the tile or opens the widget.
  function chart(key, { x, series, axes = false, format }) {
    let held = charts.get(key);
    if (!held) {
      held = { node: element("div", "kit-chart"), plot: null };
      charts.set(key, held);
      // Drawn once the node is on screen and has a size, and again when that changes.
      held.watcher = new ResizeObserver(() => draw(held));
      held.watcher.observe(held.node);
    }
    held.data = [x, ...series.map((line) => line.values)];
    held.series = series;
    held.axes = axes;
    held.format = format;
    if (held.plot && held.shape !== shapeOf(held)) {
      held.plot.destroy();
      held.plot = null;
    }
    if (held.plot) held.plot.setData(held.data);
    else draw(held);
    return held.node;
  }

  // What would need the chart rebuilt, rather than given new data.
  function shapeOf(held) {
    return JSON.stringify([held.axes, held.series.map((line) => [line.colour, line.fill, line.label])]);
  }

  async function draw(held) {
    const { clientWidth: width, clientHeight: height } = held.node;
    if (!width || !height) return;
    if (held.plot) return held.plot.setSize({ width, height });
    if (held.building) return;
    held.building = true;
    try {
      const Plot = await loadChartLibrary();
      const muted = paletteColour("muted");
      const grid = { stroke: paletteColour("line"), width: 1 };
      const axis = { stroke: muted, grid, ticks: { show: false }, font: "12px Inter, system-ui, sans-serif" };
      held.shape = shapeOf(held);
      held.node.replaceChildren();
      // Read with a finger wherever there is room, which a tile has not.
      const read = !held.node.closest(".widget:not(.maximized)");
      const colours = held.series.map((line) => paletteColour(line.colour ?? "accent"));
      held.plot = new Plot(
        {
          width: held.node.clientWidth,
          height: held.node.clientHeight,
          legend: { show: false },
          cursor: read
            ? { show: true, y: false, drag: { x: false, y: false }, points: { size: 11, width: 2, fill: (plot, at) => colours[at - 1], stroke: paletteColour("surface") } }
            : { show: false },
          hooks: read ? { setCursor: [() => showReading(held)] } : {},
          padding: held.axes ? [8, 22, 0, 0] : [4, 0, 4, 0],
          axes: held.axes ? [axis, { ...axis, size: 52 }] : [{ show: false }, { show: false }],
          series: [
            {},
            ...held.series.map((line) => {
              const colour = paletteColour(line.colour ?? "accent");
              return {
                label: line.label,
                stroke: colour,
                width: 2,
                points: { show: false },
                fill: line.fill ? faint(colour) : undefined,
              };
            }),
          ],
        },
        held.data,
        held.node
      );
      if (read) readByFinger(held);
    } catch (error) {
      held.node.replaceChildren(element("div", "message", error.message));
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
      if (event.pointerType !== "mouse" && over.hasPointerCapture(event.pointerId)) moveTo(event);
    });
    // What was read stays a moment after the finger lifts.
    const lift = (event) => {
      if (event.pointerType === "mouse") return;
      clearTimeout(held.letGo);
      held.letGo = setTimeout(() => held.plot?.setCursor({ left: -10, top: -10 }), READING_STAYS_MS);
    };
    over.addEventListener("pointerup", lift);
    over.addEventListener("pointercancel", lift);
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
    reading.replaceChildren(element("div", "kit-chart-when", momentText(times, at)));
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
      const library = await loadMapLibrary();
      if (!isOnScreen() || !held.node.isConnected) return;
      const moves = held.wanted.moves === true;
      const made = new library.Map({
        container: held.node,
        style: mapStyle(),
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
    made.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], { padding: 48, maxZoom: 13, animate: false });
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

  return { number, chart, map, mapTaps, notice, discard };
}
