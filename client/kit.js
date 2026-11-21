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
//
// The libraries behind them are kept in client/vendor/ and served from here,
// so the display depends on no other site: NumberFlow (rolling numbers), uPlot
// (charts), Lucide (icons) and the Inter typeface. docs/clank-playbook.md says
// when to use what.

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

// What one widget's kit remembers between drawings. `tile` is the widget's
// outer node, for notice().
function widgetKit(tile) {
  const numbers = new Map(); // key -> { node, value }
  const charts = new Map(); // key -> { node, plot, data, watcher }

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
  //   axes    true to show the time and value scales (worth it when maximised)
  function chart(key, { x, series, axes = false }) {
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
      held.plot = new Plot(
        {
          width: held.node.clientWidth,
          height: held.node.clientHeight,
          legend: { show: false },
          cursor: { show: false },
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
    } catch (error) {
      held.node.replaceChildren(element("div", "message", error.message));
    } finally {
      held.building = false;
    }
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
  }

  return { number, chart, notice, discard };
}
