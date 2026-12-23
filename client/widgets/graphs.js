"use strict";
// The Graphs dashboard: a few graphs new each day, a wall of thousands to
// browse, and a gallery of what others have drawn.
//
// The numbers are Our World in Data's, by way of the `graphs` source
// (desk_display/providers/graphs.py says what a chart holds). They are drawn
// here and not shown as pictures, so that any of them can be played through
// the years, read with a finger, and looked at another way: the same numbers
// as a map, a race, lines, a swarm of dots, stripes, a stream or bubbles. A
// country picked in one shape stays picked in the next.
{
  const SOURCE = "graphs";
  const CREDIT = "Our World in Data, CC BY";
  const SHAPES = {
    map: { label: "Map" },
    bubbles: { label: "Bubbles" },
    race: { label: "Race" },
    lines: { label: "Lines" },
    stream: { label: "Stream" },
    stripes: { label: "Stripes" },
    swarm: { label: "Swarm" },
  };
  // The order in which things are given colours. Neighbours in it are as far
  // apart as the palette allows in every look and flavour, to an eye that
  // confuses red and green as well; past the last, things share the quiet
  // colour. Whatever has one also has its name beside it.
  const ORDER = ["peach", "mauve", "green", "blue", "yellow", "pink", "red", "teal"];
  const MOST_PICKED = 5;
  const SAVED_KEPT = 60;
  // A number a country last gave is still shown this many years on.
  const CARRY_YEARS = 10;
  const CARDS_HELD = 180;
  const REPLAY_MS = 120000;

  // ---- The outlines of the countries ----

  let outlines = null;
  function loadOutlines() {
    outlines ??= fetch("/client/vendor/countries.json")
      .then((response) => {
        if (!response.ok) throw new Error("The map could not be loaded");
        return response.json();
      })
      .then((countries) => Object.fromEntries(Object.entries(countries).map(([code, rings]) => [code, rings.map(ringPoints)])))
      .catch((error) => {
        outlines = null;
        throw error;
      });
    return outlines;
  }

  // The Equal Earth projection: a country looks as large as it is, which is
  // what a map coloured by country has to keep.
  function onEarth(longitude, latitude) {
    const root = Math.sqrt(3) / 2;
    const turn = Math.asin(root * Math.sin((latitude * Math.PI) / 180));
    const square = turn * turn;
    const sixth = square ** 3;
    const across = ((longitude * Math.PI) / 180) * Math.cos(turn);
    return [across / (root * (1.340264 - 0.243318 * square + sixth * (0.006251 + 0.034164 * square))), turn * (1.340264 - 0.081106 * square + sixth * (0.000893 + 0.003796 * square))];
  }
  const EARTH = { left: -2.62, right: 2.62, top: onEarth(0, 83.5)[1], bottom: onEarth(0, -56)[1] };

  function ringPoints(steps) {
    const points = [];
    let [x, y] = [0, 0];
    for (let at = 0; at < steps.length; at += 2) {
      x += steps[at];
      y += steps[at + 1];
      points.push(onEarth(x / 10, y / 10));
    }
    return points;
  }

  // ---- Numbers and words ----

  const isNumber = (value) => typeof value === "number" && Number.isFinite(value);
  const mix = (from, to, share) => from + (to - from) * share;
  const limit = (value, low, high) => Math.min(Math.max(value, low), high);
  const ease = (share) => 1 - (1 - share) ** 3;

  function numberText(value, chart, { long = false, unit = chart.unit, short = chart.short_unit } = {}) {
    const size = Math.abs(value);
    const options = size >= 1e4 && !(long && size < 1e6) ? { notation: "compact", maximumFractionDigits: long ? 2 : 1 } : { maximumSignificantDigits: long ? 4 : 3 };
    const text = new Intl.NumberFormat("en-US", options).format(value);
    if (short?.startsWith("$")) return `${value < 0 ? "-" : ""}$${text.replace("-", "")}`;
    if (short === "%" || unit === "%") return `${text}%`;
    return long && unit && unit.length <= 34 ? `${text} ${unit}` : text;
  }

  function niceMarks(low, high, count) {
    const span = high - low || 1;
    const rough = span / Math.max(count, 1);
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 5, 10].find((times) => times * power >= rough) * power;
    const marks = [];
    for (let at = Math.ceil(low / step - 1e-9) * step; at <= high + step * 1e-6; at += step) marks.push(Math.abs(at) < step * 1e-9 ? 0 : at);
    return marks;
  }

  // One way of placing numbers along a length: evenly, or by tens.
  function scale(low, high, from, to, log) {
    if (!log) {
      const span = high - low || 1;
      const place = (value) => from + ((value - low) / span) * (to - from);
      return Object.assign(place, { low, high, log, marks: (count) => niceMarks(low, high, count) });
    }
    const [first, last] = [Math.log10(low), Math.log10(high)];
    const place = (value) => (value <= low ? from : from + ((Math.log10(value) - first) / (last - first || 1)) * (to - from));
    const marks = (count) => {
      const found = [];
      for (let power = Math.ceil(first - 1e-9); power <= last + 1e-9; power += 1) found.push(10 ** power);
      const every = Math.ceil(found.length / Math.max(count, 2));
      return found.filter((mark, index) => index % every === 0);
    };
    return Object.assign(place, { low, high, log, marks });
  }

  // ---- Getting a chart ready to draw ----

  // A value for each time: between two known ones, on the way from one to the
  // other; after the last, that one for a while.
  function filled(values, times) {
    const full = [...values];
    let last = -1;
    for (let at = 0; at < values.length; at += 1) {
      if (!isNumber(values[at])) continue;
      if (last >= 0) for (let gap = last + 1; gap < at; gap += 1) full[gap] = mix(values[last], values[at], (times[gap] - times[last]) / (times[at] - times[last]));
      last = at;
    }
    if (last >= 0) for (let gap = last + 1; gap < values.length && times[gap] - times[last] <= CARRY_YEARS; gap += 1) full[gap] = values[last];
    return full;
  }

  const valueAt = (values, at) => {
    const low = Math.floor(at);
    const [from, to] = [values[low], values[Math.min(low + 1, values.length - 1)]];
    if (!isNumber(from)) return at - low > 0.5 && isNumber(to) ? to : null;
    return isNumber(to) ? mix(from, to, at - low) : from;
  };

  // Names beside the ends of lines, each as near its own (y) as it can be
  // with none over another (at).
  function keepApart(ends, top, bottom) {
    ends.sort((a, b) => a.y - b.y);
    const room = Math.min(15, (bottom - top) / Math.max(ends.length - 1, 1));
    for (const end of ends) end.at = end.y;
    for (let round = 0; round < 12; round += 1) {
      for (let at = 1; at < ends.length; at += 1) {
        const over = room - (ends[at].at - ends[at - 1].at);
        if (over <= 0) continue;
        ends[at - 1].at -= over / 2;
        ends[at].at += over / 2;
      }
    }
    ends.forEach((end, at) => (end.at = Math.max(end.at, at ? ends[at - 1].at + room : top)));
    for (let at = ends.length - 1; at >= 0; at -= 1) ends[at].at = Math.min(ends[at].at, at < ends.length - 1 ? ends[at + 1].at - room : bottom);
  }

  // "Exports to Asia", "Exports to Africa": without the words they all share.
  function shortNames(names) {
    const words = names.map((name) => name.split(" "));
    let shared = 0;
    while (words.every((one) => one.length > shared + 1 && one[shared] === words[0][shared])) shared += 1;
    const short = words.map((one) => one.slice(shared).join(" "));
    return names.length > 1 && new Set(short).size === names.length ? short.map((name) => name[0].toUpperCase() + name.slice(1)) : names;
  }

  function ready(chart, place) {
    const { times } = chart;
    let rows;
    if (chart.mode === "parts") {
      const which = place && chart.places[place] ? place : Object.keys(chart.places)[0];
      const names = shortNames(chart.parts);
      rows = names.map((name, index) => ({ name, code: "", group: false, values: chart.places[which][index] }));
    } else if (chart.mode === "bubbles") {
      rows = chart.rows.map((row) => ({ ...row, values: row.y, fullX: filled(row.x, times) }));
    } else rows = chart.rows;
    rows = rows.map((row) => ({ ...row, full: filled(row.values, times) }));
    const singles = rows.filter((row) => !row.group);
    const known = times.map((time, at) => singles.filter((row) => isNumber(row.full[at])).length);
    const most = Math.max(...known, 1);
    const end = chart.projected_from ?? times.length;
    // Where what is drawn along time begins: not in years with nothing in them.
    const begin = Math.max(times.findIndex((time, at) => rows.some((row) => isNumber(row.full[at]))), 0);
    // Where a picture of one moment starts from, and where it rests.
    let first = known.findIndex((count) => count >= most * 0.5);
    let rest = end - 1;
    while (rest > 0 && known[rest] < most * 0.8) rest -= 1;
    if (rest <= first) first = 0;
    const numbers = singles.flatMap((row) => row.full.filter(isNumber));
    const low = numbers.reduce((least, value) => Math.min(least, value), Infinity);
    const high = numbers.reduce((top, value) => Math.max(top, value), -Infinity);
    const sorted = [...numbers].sort((a, b) => a - b);
    const middle = sorted[Math.floor(sorted.length / 2)] ?? 0;
    // A few giants and a crowd near nothing: tens tell them apart.
    const steep = low >= 0 && high / Math.max(middle, high * 1e-9) > 25;
    const least = sorted.find((value) => value > 0) ?? 1;
    return { rows, singles, begin, first: Math.max(first, 0), rest, low, high, steep, least: Math.max(least, high / 1e6), ranks: new Map(), swarms: new Map() };
  }

  // ---- The painter ----
  //
  // One canvas that draws one chart in one shape at one moment, moves from
  // moment to moment, and says what is under a finger.
  //   size    "card" (a thumbnail: marks and hardly a word), "tile", "full"
  //   onTime  told the moment shown, as a place in chart.times
  //   onPick  told when what is picked has changed
  function painter({ size = "full", onTime, onPick } = {}) {
    const node = element("div", `graph-plot graph-at-${size}`);
    const canvas = element("canvas");
    const probe = element("i", "graph-probe");
    const reading = element("div", "graph-reading");
    reading.hidden = true;
    node.append(canvas, probe, reading);
    const pen = canvas.getContext("2d");
    const me = { node, at: 0, playing: false, picked: new Set(), chart: null, shape: "" };
    let data = null;
    let place = null;
    let [width, height] = [0, 0];
    let paint = null;
    let arrived = 1;
    let frame = 0;
    let before = 0;
    let finger = null;
    let spots = [];
    let shapesOf = null;
    let paths = null;
    let from = 0;

    // The palette's colours as they are here, whatever the look makes them of.
    function colours() {
      const held = new Map();
      const dry = document.createElement("canvas").getContext("2d");
      const named = (name) => {
        if (!held.has(name)) {
          probe.style.color = `var(--${name})`;
          dry.fillStyle = "#808080";
          dry.fillStyle = getComputedStyle(probe).color;
          held.set(name, /^#/.test(dry.fillStyle) ? dry.fillStyle : "#808080");
        }
        return held.get(name);
      };
      const surface = named("surface");
      const accent = named("accent");
      const face = getComputedStyle(node).fontFamily;
      const low = blend(surface, accent, 0.24);
      const top = blend(accent, named("text"), 0.62);
      return {
        named,
        surface,
        accent,
        text: named("text"),
        muted: named("muted"),
        line: blend(surface, named("text"), 0.14),
        quiet: blend(surface, named("text"), 0.3),
        nothing: blend(surface, named("text"), 0.08),
        font: (points, weight = 400) => `${weight} ${points}px ${face}`,
        // From little to much, in one colour.
        ramp: (share) => (share < 0.6 ? blend(low, accent, limit(share, 0, 1) / 0.6) : blend(accent, top, (limit(share, 0, 1) - 0.6) / 0.4)),
        // Below and above nothing, in two.
        ways: (share) => blend(blend(surface, named("text"), 0.2), named(share < 0 ? "blue" : "peach"), limit(Math.abs(share), 0, 1)),
      };
    }

    function shadeOf(value) {
      const { chart } = me;
      if (data.low < 0 && data.high > 0) {
        const most = Math.max(...[data.low, data.high].map(Math.abs));
        return paint.ways(Math.sign(value) * Math.sqrt(Math.abs(value) / most));
      }
      const steps = chart.steps ?? [];
      if (steps.length < 2) return paint.ramp((value - data.low) / (data.high - data.low || 1));
      const edges = [Math.min(data.low, steps[0]), ...steps, Math.max(data.high, steps.at(-1))];
      let at = 0;
      while (at < edges.length - 2 && value > edges[at + 1]) at += 1;
      return paint.ramp((at + limit((value - edges[at]) / (edges[at + 1] - edges[at] || 1), 0, 1)) / (edges.length - 1));
    }

    // Words with a rim of the tile's own colour, to be read over anything.
    function say(text, x, y, { points = 12, weight = 400, colour = paint.text, align = "left", base = "middle", rim = true, most } = {}) {
      pen.font = paint.font(points, weight);
      pen.textAlign = align;
      pen.textBaseline = base;
      let words = text;
      if (most) while (words.length > 2 && pen.measureText(words).width > most) words = `${words.slice(0, -2).trimEnd()}…`;
      if (rim) {
        pen.lineJoin = "round";
        pen.lineWidth = 3.5;
        pen.strokeStyle = paint.surface;
        pen.strokeText(words, x, y);
      }
      pen.fillStyle = colour;
      pen.fillText(words, x, y);
      return pen.measureText(words).width;
    }

    const wide = (text, points = 12, weight = 400) => {
      pen.font = paint.font(points, weight);
      return pen.measureText(text).width;
    };
    const line = (x1, y1, x2, y2, colour = paint.line, thick = 1) => {
      pen.beginPath();
      pen.moveTo(x1, y1);
      pen.lineTo(x2, y2);
      pen.strokeStyle = colour;
      pen.lineWidth = thick;
      pen.stroke();
    };
    const dot = (x, y, radius, colour, ring = paint.surface) => {
      pen.beginPath();
      pen.arc(x, y, Math.max(radius, 0), 0, Math.PI * 2);
      pen.fillStyle = colour;
      pen.fill();
      if (ring) {
        pen.strokeStyle = ring;
        pen.lineWidth = 1.5;
        pen.stroke();
      }
    };

    const card = size === "card";
    const labelAt = (at) => me.chart.labels[limit(Math.round(at), 0, me.chart.labels.length - 1)];
    const isAhead = (at) => me.chart.projected_from !== null && me.chart.projected_from !== undefined && Math.round(at) >= me.chart.projected_from;
    const chosen = () => {
      if (me.picked.size) return data.rows.filter((row) => me.picked.has(row.name));
      if (me.chart.mode === "parts") {
        // The largest of them, as many as there is room to name.
        const size = (row) => row.full.findLast(isNumber) ?? -Infinity;
        const room = card ? ORDER.length : limit(Math.floor((height - 30) / 14), 3, ORDER.length);
        const largest = [...data.rows].sort((a, b) => size(b) - size(a)).slice(0, room);
        return data.rows.filter((row) => largest.includes(row));
      }
      const wanted = data.rows.filter((row) => me.chart.selected?.includes(row.name));
      return (wanted.length ? wanted : data.singles).slice(0, MOST_PICKED);
    };
    // In a race each has a colour from when it first comes into the running:
    // whichever fewest of those running with it have.
    function racingColours() {
      if (data.racing) return data.racing;
      const given = new Map();
      for (let at = data.begin; at < me.chart.times.length; at += 1) {
        const running = [...rankAt(at).keys()].slice(0, 14);
        for (const [rank, name] of running.entries()) {
          if (given.has(name)) continue;
          const near = running.slice(Math.max(rank - 2, 0), rank + 3).map((other) => given.get(other));
          const used = (colour) => running.filter((other) => given.get(other) === colour).length + (near.includes(colour) ? 3 : 0);
          given.set(name, ORDER.reduce((best, colour) => (used(colour) < used(best) ? colour : best)));
        }
      }
      return (data.racing = given);
    }
    // A thing keeps its colour whatever else is picked.
    const colourOf = (row) => {
      const order = me.chart.mode === "parts" ? data.rows : [...data.rows].filter((one) => me.chart.selected?.includes(one.name));
      const known = order.findIndex((one) => one.name === row.name);
      if (known >= 0) return paint.named(ORDER[known] ?? "muted");
      const taken = [...me.picked].filter((name) => !order.some((one) => one.name === name));
      const index = taken.includes(row.name) ? taken.indexOf(row.name) : data.rows.indexOf(row);
      return paint.named(ORDER[(order.length + index) % ORDER.length]);
    };

    function bigYear(x, y, align = "right") {
      const points = limit(Math.min(width * 0.09, height * 0.16), 20, 64);
      pen.globalAlpha = 0.5;
      say(labelAt(me.at), x, y, { points, weight: 600, colour: paint.muted, align, base: "alphabetic", rim: false });
      pen.globalAlpha = 1;
      if (isAhead(me.at)) say("projected", x, y + 14, { points: 12, colour: paint.muted, align });
    }

    // What runs along the foot of a chart over time.
    function timeAxis(across, bottom) {
      const { times, labels } = me.chart;
      const room = Math.max(Math.floor((across.to - across.from) / 90), 1);
      let marks = niceMarks(times[data.begin], times.at(-1), room).filter((mark) => Number.isInteger(mark));
      if (marks.length < 2) marks = [times[data.begin], times.at(-1)];
      let clear = -Infinity;
      for (const mark of marks) {
        const exact = times.indexOf(mark);
        const text = exact >= 0 ? labels[exact] : mark < 0 ? `${Math.round(-mark)} BCE` : String(Math.floor(mark));
        const half = wide(text) / 2;
        const x = limit(across(mark), across.from + half, across.to - half);
        if (x - half < clear) continue;
        clear = x + half + 10;
        say(text, x, bottom + 14, { colour: paint.muted, align: "center" });
      }
    }

    // ---- The shapes ----

    const drawings = {
      map() {
        const foot = card ? 0 : 34;
        const scaled = Math.min(width / (EARTH.right - EARTH.left), (height - foot) / (EARTH.top - EARTH.bottom));
        const left = (width - scaled * (EARTH.right - EARTH.left)) / 2;
        const top = (height - foot - scaled * (EARTH.top - EARTH.bottom)) / 2;
        const key = [width, height].join();
        if (!shapesOf) return;
        if (paths?.key !== key) {
          paths = { key, by: new Map() };
          for (const [code, rings] of Object.entries(shapesOf)) {
            const path = new Path2D();
            for (const ring of rings) {
              ring.forEach(([x, y], index) => path[index ? "lineTo" : "moveTo"](left + (x - EARTH.left) * scaled, top + (EARTH.top - y) * scaled));
              path.closePath();
            }
            paths.by.set(code, path);
          }
        }
        const values = new Map(data.singles.map((row) => [row.code, row]));
        spots = [];
        const marked = [];
        for (const [code, path] of paths.by) {
          const row = values.get(code);
          const value = row ? valueAt(row.full, me.at) : null;
          pen.fillStyle = isNumber(value) ? blend(paint.nothing, shadeOf(value), arrived) : paint.nothing;
          pen.fill(path);
          pen.strokeStyle = paint.surface;
          pen.lineWidth = card ? 0.5 : 0.8;
          pen.stroke(path);
          if (row) spots.push({ row, path });
          if (row && me.picked.has(row.name)) marked.push(path);
        }
        for (const path of marked) {
          pen.strokeStyle = paint.text;
          pen.lineWidth = 2;
          pen.stroke(path);
        }
        if (card) return;
        if (me.chart.times.length > 1) bigYear(14, height - foot - 10, "left");
        rampKey(width / 2, height - 24, Math.min(width * 0.7, 460));
      },

      race() {
        const { rows, steady } = racing();
        const names = card ? 11 : 13;
        const tall = card ? 19 : limit(height / 11, 26, 44);
        const count = Math.max(Math.min(Math.floor((height - (card ? 0 : 6)) / tall), rows.length, card ? 7 : 14), 1);
        const slot = height / count > tall * 1.35 ? tall * 1.35 : height / count;
        const [here, next] = [rankAt(Math.floor(me.at)), rankAt(Math.min(Math.floor(me.at) + 1, me.chart.times.length - 1))];
        // They change places quickly, so that names are over each other briefly.
        const share = ease(limit((me.at - Math.floor(me.at) - 0.25) * 2, 0, 1));
        const shown = rows
          .map((row) => ({ row, value: valueAt(row.full, me.at), rank: mix(here.get(row.name) ?? count + 2, next.get(row.name) ?? count + 2, share) }))
          .filter((one) => isNumber(one.value) && one.rank < count + 0.6);
        const top = shown.reduce((most, one) => Math.max(most, one.value), 0);
        const low = shown.reduce((least, one) => Math.min(least, one.value), 0);
        const room = Math.min(shown.reduce((most, one) => Math.max(most, wide(one.row.name, names)), 0), width * 0.36) + 10;
        const end = wide(numberText(top, me.chart), names, 600) + 12;
        const across = scale(low, top || 1, room, width - end, false);
        spots = [];
        for (const { row, value, rank } of shown) {
          const y = rank * slot;
          const thick = Math.min(slot * 0.68, 26);
          const [a, b] = [across(0), mix(across(0), across(value), arrived)];
          pen.globalAlpha = limit(count + 0.6 - rank, 0, 1);
          pen.fillStyle = steady ? paint.accent : paint.named(me.chart.mode === "parts" ? ORDER[rows.indexOf(row)] ?? "muted" : racingColours().get(row.name) ?? "muted");
          if (me.picked.size && !me.picked.has(row.name)) pen.globalAlpha *= 0.4;
          pen.beginPath();
          pen.roundRect(Math.min(a, b), y + (slot - thick) / 2, Math.max(Math.abs(b - a), 2), thick, value < 0 ? [4, 0, 0, 4] : [0, 4, 4, 0]);
          pen.fill();
          say(row.name, room - 8, y + slot / 2, { points: names, align: "right", most: room - 10, rim: false });
          say(numberText(value, me.chart), Math.max(b, a) + 6, y + slot / 2, { points: names, weight: 600, rim: false });
          pen.globalAlpha = 1;
          spots.push({ row, box: [0, y, width, slot], end: Math.max(a, b) + end });
        }
        // The year, where the bars leave it room.
        const reached = Math.max(...spots.filter((spot) => spot.box[1] + slot > height - 70).map((spot) => spot.end), 0);
        if (!card && me.chart.times.length > 1 && reached < width - wide("2000", limit(Math.min(width * 0.09, height * 0.16), 20, 64), 600) - 24) bigYear(width - 6, height - 20);
      },

      lines() {
        const { times } = me.chart;
        const marked = chosen().filter((row) => row.full.some(isNumber));
        const others = data.singles.filter((row) => !marked.includes(row)).slice(0, card ? 24 : 240);
        const all = [...marked, ...(me.chart.mode === "parts" ? [] : others)].flatMap((row) => row.full.filter(isNumber));
        let [low, high] = [Math.min(...all), Math.max(...all)];
        const log = data.steep && low >= 0 && me.chart.mode !== "parts";
        if (log) low = data.least;
        else if (low > 0 && low < high * 0.5) low = 0;
        const foot = card ? 4 : 28;
        const names = card ? 0 : Math.min(Math.max(...marked.map((row) => wide(row.name, 12, 600)), 0) + 16, width * 0.3);
        const up = scale(low, high, height - foot, 12, log);
        const marks = card ? [] : up.marks(Math.max(Math.floor(height / 50), 3));
        const side = card ? 2 : Math.max(...marks.map((mark) => wide(numberText(mark, me.chart))), 20) + 10;
        const across = scale(times[data.begin], times.at(-1), side, width - names - 6, false);
        Object.assign(across, { from: side, to: width - names - 6 });
        for (const mark of marks) {
          line(side, up(mark), across.to, up(mark));
          say(numberText(mark, me.chart), side - 8, up(mark), { colour: paint.muted, align: "right" });
        }
        if (!card) timeAxis(across, height - foot);
        spots = [];
        const last = card ? times.length - 1 : mix(data.begin, me.at, ease(arrived));
        const trace = (row, colour, thick) => {
          const { projected_from: turns } = me.chart;
          pen.strokeStyle = colour;
          pen.lineWidth = thick;
          pen.lineJoin = "round";
          pen.lineCap = "round";
          let end = null;
          for (const ahead of [false, true]) {
            if (ahead && !turns) continue;
            pen.setLineDash(ahead ? [5, 5] : []);
            pen.beginPath();
            let on = false;
            const [start, stop] = ahead ? [turns - 1, times.length - 1] : [0, turns ? turns - 1 : times.length - 1];
            for (let at = start; at <= Math.min(stop, Math.floor(last)); at += 1) {
              // Nothing at all has no place on a scale of tens.
              if (!isNumber(row.full[at]) || (log && row.full[at] <= 0)) {
                on = false;
                continue;
              }
              end = [across(times[at]), up(row.full[at])];
              pen[on ? "lineTo" : "moveTo"](...end);
              on = true;
            }
            const part = last - Math.floor(last);
            if (on && part > 0 && Math.floor(last) >= start && Math.floor(last) < stop) {
              const value = valueAt(row.full, last);
              if (isNumber(value) && !(log && value <= 0)) {
                end = [across(mix(times[Math.floor(last)], times[Math.floor(last) + 1], part)), up(value)];
                pen.lineTo(...end);
              }
            }
            pen.stroke();
          }
          pen.setLineDash([]);
          return end;
        };
        if (me.chart.mode !== "parts") {
          pen.globalAlpha = card ? 0.7 : others.length > 60 ? 0.42 : 0.65;
          for (const row of others) {
            trace(row, paint.quiet, 1);
            spots.push({ row, line: [across, up] });
          }
          pen.globalAlpha = 1;
        }
        const ends = [];
        for (const row of [...marked].reverse()) {
          const colour = colourOf(row);
          const end = trace(row, colour, card ? 1.75 : 2.25);
          spots.push({ row, line: [across, up] });
          if (end) {
            if (!card) dot(...end, 4.5, colour);
            ends.push({ row, x: end[0], y: end[1], at: end[1] });
          }
        }
        if (card) return;
        // Names at the ends, moved apart where they would touch.
        keepApart(ends, 8, height - foot - 4);
        for (const end of ends) say(end.row.name, end.x + 9, end.at, { weight: 600, most: names - 6 });
        if (log) say("each step up is ten times more", side + 6, 8, { points: 11, colour: paint.muted });
        if (me.at < times.length - 1.01) bigYear(across.to, height - foot - 10);
        reach(across, up, spots);
      },

      stream() {
        const { times } = me.chart;
        const rows = streaming();
        const foot = card ? 0 : 28;
        const totals = times.map((time, at) => rows.reduce((sum, row) => sum + Math.max(row.full[at] ?? 0, 0), 0));
        const up = scale(0, Math.max(...totals, 1e-12), height - foot, card ? 2 : 12, false);
        const marks = card ? [] : up.marks(Math.max(Math.floor(height / 55), 3));
        const side = card ? 0 : Math.max(...marks.map((mark) => wide(numberText(mark, me.chart))), 20) + 10;
        const names = card ? 0 : Math.min(Math.max(...rows.map((row) => wide(row.name, 12, 600)), 0) + 14, width * 0.28);
        const across = scale(times[data.begin], times.at(-1), side, width - names, false);
        Object.assign(across, { from: side, to: width - names });
        const base = times.map(() => 0);
        const last = card ? times.length - 1 : mix(data.begin, me.at, ease(arrived));
        const till = Math.max(Math.ceil(last), 1);
        pen.save();
        pen.beginPath();
        pen.rect(side, 0, across(mix(times[Math.floor(last)], times[Math.min(Math.floor(last) + 1, times.length - 1)], last % 1)) - side, height - foot);
        pen.clip();
        spots = [];
        const ends = [];
        for (const row of rows) {
          const floor = [...base];
          row.full.forEach((value, at) => (base[at] += Math.max(value ?? 0, 0)));
          const roof = [...base];
          pen.beginPath();
          for (let at = data.begin; at <= till; at += 1) pen[at > data.begin ? "lineTo" : "moveTo"](across(times[at]), up(roof[at]));
          for (let at = till; at >= data.begin; at -= 1) pen.lineTo(across(times[at]), up(floor[at]));
          pen.closePath();
          pen.fillStyle = colourOf(row);
          if (me.picked.size && !me.picked.has(row.name)) pen.globalAlpha = 0.35;
          pen.fill();
          pen.globalAlpha = 1;
          pen.strokeStyle = paint.surface;
          pen.lineWidth = card ? 1 : 2;
          pen.stroke();
          spots.push({ row, band: [across, up, floor, roof] });
          const at = Math.min(Math.round(last), times.length - 1);
          ends.push({ row, y: (up(floor[at]) + up(roof[at])) / 2, tall: up(floor[at]) - up(roof[at]) });
        }
        pen.restore();
        if (card) return;
        for (const mark of marks) say(numberText(mark, me.chart), side - 8, up(mark), { colour: paint.muted, align: "right" });
        timeAxis(across, height - foot);
        const x = across(mix(times[Math.floor(last)], times[Math.min(Math.floor(last) + 1, times.length - 1)], last % 1));
        // Every band is named, the thickest where they are and the rest near.
        keepApart(ends, 8, height - foot - 6);
        for (const end of ends) {
          pen.fillStyle = colourOf(end.row);
          pen.fillRect(x + 5, end.at - 5, 4, 10);
          say(end.row.name, x + 13, end.at, { weight: 600, most: names - 14 });
        }
        if (me.chart.projected_from && !card) {
          const turn = across(times[me.chart.projected_from]);
          line(turn, 12, turn, height - foot, paint.muted, 1);
          say("projected", turn + 5, 14, { points: 11, colour: paint.muted });
        }
        reach(across, up, spots);
      },

      stripes() {
        const { times } = me.chart;
        const foot = card ? 0 : 26;
        const tall = card ? 13 : 22;
        const count = Math.min(Math.max(Math.floor((height - foot) / tall), 1), data.singles.length, card ? 10 : 24);
        const marked = data.rows.filter((row) => me.picked.has(row.name));
        const rows = [...marked, ...data.singles.filter((row) => !marked.includes(row))].slice(0, count);
        const end = me.chart.projected_from ? me.chart.projected_from - 1 : times.length - 1;
        const last = (row) => valueAt(row.full, end) ?? row.full.findLast(isNumber) ?? -Infinity;
        rows.sort((a, b) => last(b) - last(a));
        const names = card ? 0 : Math.min(Math.max(...rows.map((row) => wide(row.name)), 0) + 10, width * 0.3);
        const slot = (height - foot) / rows.length;
        const cell = (width - names) / times.length;
        const shown = card ? times.length : (me.at + 1) * arrived;
        spots = [];
        rows.forEach((row, index) => {
          const y = index * slot;
          for (let at = 0; at < Math.min(times.length, shown); at += 1) {
            const value = row.full[at];
            pen.fillStyle = isNumber(value) ? shadeOf(value) : paint.nothing;
            pen.fillRect(names + at * cell, y + (card ? 0.5 : 1), Math.ceil(cell + 0.4), slot - (card ? 1 : 2));
          }
          if (!card) say(row.name, names - 8, y + slot / 2, { align: "right", most: names - 10, weight: me.picked.has(row.name) ? 700 : 400, rim: false });
          spots.push({ row, cells: [names, y, cell, slot] });
        });
        if (card) return;
        const across = (time) => {
          const at = times.findIndex((one) => one >= time);
          return names + ((at < 0 ? times.length - 1 : at) + 0.5) * cell;
        };
        timeAxis(Object.assign(across, { from: names, to: width }), height - foot);
      },

      swarm() {
        const foot = card ? 4 : 44;
        const [low, high] = data.steep ? [data.least, data.high] : [data.low, data.high];
        const pad = card ? 8 : 18;
        const across = scale(low, high, pad, width - pad, data.steep);
        const room = (height - foot) / 2 - (card ? 4 : 18);
        const radius = swarmRadius(across, room, limit(Math.sqrt((width * (height - foot)) / (data.singles.length * (card ? 26 : 20))), 2.5, card ? 5 : 11));
        const [here, next] = [swarmAt(Math.floor(me.at), across, radius), swarmAt(Math.min(Math.floor(me.at) + 1, me.chart.times.length - 1), across, radius)];
        const middle = (height - foot) / 2 + (card ? 0 : 6);
        const share = me.at - Math.floor(me.at);
        if (!card) {
          for (const mark of across.marks(Math.floor(width / 100))) {
            line(across(mark), 22, across(mark), height - foot);
            say(numberText(mark, me.chart), limit(across(mark), 16, width - 16), height - foot + 14, { colour: paint.muted, align: "center" });
          }
          if (data.steep && data.low <= 0) say("0", pad, height - foot + 14, { colour: paint.muted, align: "center" });
          say(`${me.chart.measure || me.chart.title}${data.steep ? ". Each step is ten times more" : ""}`, width / 2, height - 10, { points: 12, colour: paint.muted, align: "center", most: width - 20 });
        }
        spots = [];
        const labels = [];
        const known = data.singles.filter((row) => isNumber(valueAt(row.full, me.at)));
        const ranked = [...known].sort((a, b) => valueAt(a.full, me.at) - valueAt(b.full, me.at));
        const named = new Set(me.picked.size ? me.picked : [ranked[0]?.name, ranked.at(-1)?.name, ranked[Math.floor(ranked.length / 2)]?.name, ...data.singles.slice(0, 4).map((row) => row.name)]);
        const spread = Math.max(...[...here.values(), ...next.values()].map((spot) => Math.abs(spot)), 1);
        const squeeze = Math.min(1, (room - radius) / spread);
        for (const row of known) {
          const x = across(valueAt(row.full, me.at));
          const y = middle + mix(here.get(row.name) ?? next.get(row.name) ?? 0, next.get(row.name) ?? here.get(row.name) ?? 0, share) * squeeze * ease(arrived);
          const special = named.has(row.name);
          if (!special) pen.globalAlpha = me.picked.size ? 0.4 : 0.75;
          dot(x, y, radius, paint.accent);
          pen.globalAlpha = 1;
          spots.push({ row, point: [x, y], radius });
          if (special) labels.push({ row, x, y });
        }
        if (card) return;
        const taken = [];
        for (const { row, x, y } of labels) {
          dot(x, y, radius + 1.5, paint.accent, paint.text);
          const half = wide(row.name, 12, 600) / 2;
          const at = limit(x, half + 4, width - half - 4);
          const spot = [y - radius - 11, y + radius + 12, y - radius - 26, y + radius + 27].find((one) => one > 8 && one < height - foot - 6 && !taken.some((box) => Math.abs(box.y - one) < 15 && Math.abs(box.x - at) < box.half + half + 6));
          if (spot === undefined) continue;
          taken.push({ x: at, y: spot, half });
          say(row.name, at, spot, { weight: 600, align: "center" });
        }
        if (me.chart.times.length > 1 && height > 230) bigYear(width - 6, 40);
      },

      bubbles() {
        const { chart } = me;
        const foot = card ? 4 : 44;
        const xs = data.rows.flatMap((row) => row.fullX.filter(isNumber));
        const reachOf = (values, log) => {
          const [low, high] = [Math.min(...values), Math.max(...values)];
          return log ? [low / 1.15, high * 1.15] : [low - (high - low) * 0.05, high + (high - low) * 0.05];
        };
        const [lowY, highY] = reachOf(data.rows.flatMap((row) => row.full.filter(isNumber)), chart.y_log);
        const [lowX, highX] = reachOf(xs, chart.x_log);
        const up = scale(lowY, highY, height - foot, card ? 4 : 24, chart.y_log);
        const marks = card ? [] : up.marks(Math.max(Math.floor(height / 55), 3));
        const side = card ? 4 : Math.max(...marks.map((mark) => wide(numberText(mark, chart))), 20) + 10;
        const across = scale(lowX, highX, side, width - 10, chart.x_log);
        const theirs = { unit: chart.x_unit, short: chart.x_short_unit };
        if (!card) {
          for (const mark of marks) {
            line(side, up(mark), width - 10, up(mark));
            say(numberText(mark, chart), side - 8, up(mark), { colour: paint.muted, align: "right" });
          }
          for (const mark of across.marks(Math.floor(width / 110))) {
            line(across(mark), 24, across(mark), height - foot);
            say(numberText(mark, chart, theirs), across(mark), height - foot + 14, { colour: paint.muted, align: "center" });
          }
          say(chart.measure, 0, 9, { colour: paint.muted, most: width * 0.6 });
          say(`${chart.x_measure}${chart.x_log ? ", each step ten times more" : ""}`, width - 10, height - 10, { colour: paint.muted, align: "right", most: width - 20 });
          if (chart.times.length > 1) bigYear(width - 16, height - foot - 14);
        }
        const biggest = data.rows.reduce((most, row) => Math.max(most, row.size), 0);
        const most = Math.min(width, height) * (card ? 0.09 : 0.075);
        spots = [];
        const marked = [];
        const regions = regionsOf();
        for (const row of data.rows) {
          const [value, along] = [valueAt(row.full, me.at), valueAt(row.fullX, me.at)];
          if (!isNumber(value) || !isNumber(along)) continue;
          const [x, y] = [across(along), up(value)];
          const radius = Math.max(biggest ? Math.sqrt(row.size / biggest) * most : 5, card ? 1.5 : 3) * ease(arrived);
          const colour = regions.size ? paint.named(regions.get(row.region) ?? "muted") : paint.accent;
          const on = me.picked.has(row.name);
          if (on && !card) {
            // Where it has been.
            pen.beginPath();
            for (let at = 0; at <= me.at; at += 1) if (isNumber(row.full[at]) && isNumber(row.fullX[at])) pen.lineTo(across(row.fullX[at]), up(row.full[at]));
            pen.lineTo(x, y);
            pen.strokeStyle = colour;
            pen.lineWidth = 2;
            pen.stroke();
          }
          pen.globalAlpha = me.picked.size && !on ? 0.3 : 0.82;
          dot(x, y, radius, colour);
          pen.globalAlpha = 1;
          spots.push({ row, point: [x, y], radius });
          if (!card && (on || (!me.picked.size && marked.length < 9))) marked.push({ row, x, y, radius });
        }
        const taken = [];
        for (const { row, x, y, radius } of marked) {
          const half = wide(row.name, 12, 600) / 2;
          const at = limit(x, side + half, width - half - 8);
          const inside = radius > half + 4;
          const spot = [inside ? y : y - radius - 9, y + radius + 10].find((one) => one > 26 && !taken.some((box) => Math.abs(box.y - one) < 15 && Math.abs(box.x - at) < box.half + half + 4));
          if (spot === undefined) continue;
          taken.push({ x: at, y: spot, half });
          say(row.name, at, spot, { weight: 600, align: "center" });
        }
      },
    };

    // A bar of the map's colours, with the numbers at its joins.
    function rampKey(middle, y, long) {
      const left = middle - long / 2;
      const steps = data.low < 0 && data.high > 0 ? [data.low, 0, data.high] : [data.low, ...(me.chart.steps ?? []), data.high];
      const parts = 60;
      for (let at = 0; at < parts; at += 1) {
        const place = (at / (parts - 1)) * (steps.length - 1);
        const low = Math.min(Math.floor(place), steps.length - 2);
        pen.fillStyle = shadeOf(mix(steps[low], steps[low + 1], place - low));
        pen.fillRect(left + (at * long) / parts, y, long / parts + 0.6, 7);
      }
      let clear = -Infinity;
      steps.forEach((step, index) => {
        const text = numberText(step, me.chart);
        const x = left + (index / (steps.length - 1)) * long;
        const half = wide(text, 11) / 2;
        if (x - half < clear) return;
        clear = x + half + 6;
        say(text, x, y + 16, { points: 11, colour: paint.muted, align: "center", rim: false });
      });
    }

    const racing = () => {
      const rows = data.singles;
      return { rows, steady: me.chart.times.length === 1 };
    };
    function rankAt(at) {
      if (!data.ranks.has(at)) {
        const ranked = data.singles.filter((row) => isNumber(row.full[at])).sort((a, b) => b.full[at] - a.full[at] || a.name.localeCompare(b.name));
        data.ranks.set(at, new Map(ranked.map((row, rank) => [row.name, rank])));
      }
      return data.ranks.get(at);
    }

    // What is piled up in a stream: the parts, or the places the chart is
    // about, never a total beside what it is the total of.
    function streaming() {
      if (me.chart.mode === "parts") return data.rows;
      const wanted = data.rows.filter((row) => me.chart.selected?.includes(row.name) && row.name !== "World");
      return (wanted.length >= 2 ? wanted : data.singles).slice(0, ORDER.length);
    }

    // As large as the dots can be with the pile still inside, one size for
    // every year.
    function swarmRadius(across, room, most) {
      const key = `${width} ${height}`;
      if (data.radius?.key !== key) {
        let radius = most;
        for (let turn = 0; turn < 6; turn += 1) {
          const tall = Math.max(...[data.rest, data.first].flatMap((at) => [...swarmAt(at, across, radius).values()].map(Math.abs)), 0) + radius;
          data.swarms.clear();
          if (tall <= room || radius <= 2) break;
          radius = Math.max(radius * Math.max(Math.sqrt(room / tall), 0.6), 2);
        }
        data.radius = { key, radius };
      }
      return data.radius.radius;
    }

    // How far above or below the middle each dot sits so that none covers
    // another.
    function swarmAt(at, across, radius) {
      const key = `${at} ${width} ${height}`;
      if (data.swarms.has(key)) return data.swarms.get(key);
      const placed = [];
      const found = new Map();
      const step = radius * 2 + 1.2;
      const rows = data.singles.filter((row) => isNumber(row.full[at])).sort((a, b) => a.full[at] - b.full[at]);
      for (const row of rows) {
        const x = across(row.full[at]);
        const near = placed.filter((other) => Math.abs(other.x - x) < step);
        let y = 0;
        for (let turn = 0; turn < 400; turn += 1) {
          y = (turn % 2 ? 1 : -1) * Math.ceil(turn / 2) * (radius / 1.6);
          if (!near.some((other) => (other.x - x) ** 2 + (other.y - y) ** 2 < step * step)) break;
        }
        placed.push({ x, y });
        found.set(row.name, y);
      }
      if (data.swarms.size > 200) data.swarms.clear();
      data.swarms.set(key, found);
      return found;
    }

    function regionsOf() {
      const names = [...new Set(data.rows.map((row) => row.region).filter(Boolean))].sort();
      return new Map(names.length > 1 ? names.map((name, index) => [name, ORDER[index] ?? "muted"]) : []);
    }
    me.regions = () => [...regionsOf()];

    // The line under a finger on a chart over time.
    function reach(across, up, over) {
      if (!finger) return;
      const found = underFinger(over);
      if (found) line(across(me.chart.times[found.at]), 12, across(me.chart.times[found.at]), height - 28, paint.muted, 1);
    }

    // ---- Moving ----

    function draw() {
      if (!me.chart || !width || !height) return;
      paint ??= colours();
      const sharp = Math.min(devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * sharp) || canvas.height !== Math.round(height * sharp)) {
        canvas.width = Math.round(width * sharp);
        canvas.height = Math.round(height * sharp);
      }
      pen.setTransform(sharp, 0, 0, sharp, 0, 0);
      pen.clearRect(0, 0, width, height);
      pen.globalAlpha = 1;
      drawings[me.shape]();
      if (me.playing && finger) read();
      onTime?.(me.at, labelAt(me.at), isAhead(me.at));
    }

    function tick(now) {
      frame = 0;
      const passed = before ? Math.min(now - before, 80) : 16;
      before = now;
      if (!node.isConnected || !isOnScreen()) {
        me.pause();
        arrived = 1;
        return;
      }
      if (arrived < 1) arrived = Math.min(arrived + passed / 700, 1);
      else if (me.playing) {
        const end = playsTo();
        // Long enough to follow, short enough to watch to the end.
        me.at = Math.min(me.at + (passed * (end - from)) / limit((end - from) * 260, 3500, 15000), end);
        if (me.at >= end) me.pause();
      }
      draw();
      if (arrived < 1 || me.playing) frame = requestAnimationFrame(tick);
      else before = 0;
    }
    const wake = () => {
      if (!frame) {
        before = 0;
        frame = requestAnimationFrame(tick);
      }
    };
    const overTime = () => ["lines", "stream", "stripes"].includes(me.shape);
    const playsTo = () => (overTime() || me.chart.projected_from ? me.chart.times.length - 1 : data.rest);
    const restsAt = () => (overTime() ? me.chart.times.length - 1 : data.rest);

    me.show = async (chart, shape, { where = place, keep = false } = {}) => {
      const was = me.playing && keep;
      me.pause();
      me.chart = chart;
      place = where;
      me.shape = drawings[shape] ? shape : chart.shapes[0];
      data = ready(chart, place);
      if (!keep || overTime()) me.at = restsAt();
      me.at = limit(me.at, 0, chart.times.length - 1);
      from = overTime() ? data.begin : data.first;
      reading.hidden = true;
      finger = null;
      if (me.shape === "map") {
        shapesOf ??= await loadOutlines();
        if (me.chart !== chart) return;
      }
      arrived = card || matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 0;
      if (card) draw();
      else if (was && !overTime()) me.play();
      else wake();
    };
    me.canPlay = () => Boolean(me.chart) && playsTo() - from >= 3;
    me.play = () => {
      if (!me.canPlay()) return;
      if (me.at >= playsTo() - 0.01) me.at = from;
      me.playing = true;
      node.dispatchEvent(new CustomEvent("graph-play"));
      wake();
    };
    me.pause = () => {
      if (!me.playing) return;
      me.playing = false;
      node.dispatchEvent(new CustomEvent("graph-play"));
    };
    me.seek = (at) => {
      me.pause();
      me.at = at;
      arrived = 1;
      wake();
    };
    me.redraw = wake;

    // ---- Reading with a finger ----

    function underFinger(over = spots) {
      const { x, y } = finger;
      const { times } = me.chart;
      let best = null;
      const offer = (spot, distance, at, value) => {
        if (!best || distance < best.distance) best = { row: spot.row, distance, at, value };
      };
      for (const spot of over) {
        if (spot.path) {
          const sharp = Math.min(devicePixelRatio || 1, 2);
          // On it, or within a fingertip of it: many are smaller than one.
          for (const away of [0, 6, 13]) {
            if (best && best.distance <= away) break;
            for (let turn = 0; turn < (away ? 8 : 1); turn += 1) {
              const [dx, dy] = [Math.cos((turn * Math.PI) / 4) * away, Math.sin((turn * Math.PI) / 4) * away];
              if (pen.isPointInPath(spot.path, (x + dx) * sharp, (y + dy) * sharp)) offer(spot, away);
            }
          }
        } else if (spot.box) {
          const [, top, , tall] = spot.box;
          if (y >= top && y < top + tall) offer(spot, 0);
        } else if (spot.point) {
          const distance = Math.hypot(spot.point[0] - x, spot.point[1] - y) - spot.radius;
          if (distance < 18) offer(spot, distance);
        } else if (spot.cells) {
          const [left, top, cell, tall] = spot.cells;
          if (y >= top && y < top + tall) offer(spot, 0, limit(Math.floor((x - left) / cell), 0, times.length - 1));
        } else {
          const [across, up, floor, roof] = spot.line ?? spot.band;
          let at = 0;
          for (let one = 1; one < times.length; one += 1) if (Math.abs(across(times[one]) - x) < Math.abs(across(times[at]) - x)) at = one;
          at = Math.min(at, Math.floor(me.at));
          const value = spot.row.full[at];
          if (!isNumber(value)) continue;
          if (floor) {
            if (y <= up(floor[at]) && y >= up(roof[at])) offer(spot, 0, at);
          } else offer(spot, Math.abs(up(value) - y) - (me.picked.has(spot.row.name) ? 6 : 0), at);
        }
      }
      if (best && over.some((spot) => spot.line) && best.distance > 60) return null;
      return best;
    }

    function read() {
      const found = finger && underFinger();
      if (!found) {
        reading.hidden = true;
        return null;
      }
      const at = found.at ?? Math.round(me.at);
      const { row } = found;
      const { chart } = me;
      const value = row.full[at];
      const rows = [element("div", "graph-reading-name", row.name)];
      const add = (label, text) => {
        const part = element("div", "graph-reading-row");
        part.append(element("span", "", label), element("strong", "", text));
        rows.push(part);
      };
      if (chart.mode === "bubbles") {
        if (isNumber(value)) add(chart.measure, numberText(value, chart, { long: true }));
        if (isNumber(row.fullX[at])) add(chart.x_measure, numberText(row.fullX[at], chart, { long: true, unit: chart.x_unit, short: chart.x_short_unit }));
        if (row.size) add("Population", new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(row.size));
      } else if (isNumber(value)) {
        // A year with no number of its own says which one it is reading.
        let known = at;
        while (known > 0 && !isNumber(row.values[known])) known -= 1;
        const between = known !== at && row.values.slice(at).some(isNumber);
        add(between ? `about, ${chart.labels[at]}` : chart.labels[known], numberText(value, chart, { long: true }));
        const rank = rankAt(at).get(row.name);
        if (rank !== undefined && data.singles.length > 9) add("Rank", `${rank + 1} of ${rankAt(at).size}`);
      } else add(chart.labels[at], "no number");
      reading.replaceChildren(...rows);
      reading.hidden = false;
      const [wideBox, tallBox] = [reading.offsetWidth, reading.offsetHeight];
      reading.style.left = `${limit(finger.x + (finger.x > width / 2 ? -wideBox - 18 : 18), 0, Math.max(width - wideBox, 0))}px`;
      reading.style.top = `${limit(finger.y - tallBox - 12, 0, Math.max(height - tallBox, 0))}px`;
      return found;
    }

    if (size === "full") {
      // A finger here reads the graph and does not swipe the dashboard.
      node.dataset.direct = "";
      let pressed = null;
      const where = (event) => {
        const box = canvas.getBoundingClientRect();
        finger = { x: event.clientX - box.left, y: event.clientY - box.top };
      };
      const follow = (event) => {
        if (event.pointerType !== "mouse" && !pressed) return;
        where(event);
        read();
        if (overTime()) wake();
      };
      canvas.addEventListener("pointerdown", (event) => {
        pressed = { x: event.clientX, y: event.clientY };
        canvas.setPointerCapture(event.pointerId);
        follow(event);
      });
      canvas.addEventListener("pointermove", follow);
      const lift = (event) => {
        const tapped = event.type === "pointerup" && pressed && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 9;
        pressed = null;
        if (tapped) {
          const found = finger && underFinger();
          if (found) me.pick(found.row.name);
          return;
        }
        if (event.pointerType !== "mouse" || event.type === "pointerleave") {
          finger = null;
          reading.hidden = true;
          wake();
        }
      };
      for (const kind of ["pointerup", "pointercancel", "pointerleave"]) canvas.addEventListener(kind, lift);
    }
    me.pick = (name) => {
      if (me.picked.has(name)) me.picked.delete(name);
      else me.picked.add(name);
      while (me.picked.size > MOST_PICKED) me.picked.delete(me.picked.values().next().value);
      onPick?.([...me.picked]);
      wake();
    };
    me.unpick = () => {
      me.picked.clear();
      onPick?.([]);
      wake();
    };

    new ResizeObserver(() => {
      [width, height] = [node.clientWidth, node.clientHeight];
      paint = null;
      if (card) draw();
      else wake();
    }).observe(node);
    // A thumbnail out of sight gives back what it was drawn on.
    if (card) {
      let gone = false;
      new IntersectionObserver(([entry]) => {
        if (entry.isIntersecting && gone) draw();
        else if (!entry.isIntersecting && canvas.width) canvas.width = canvas.height = 0;
        gone = !entry.isIntersecting;
      }, { rootMargin: "300px" }).observe(node);
    }
    return me;
  }

  // ---- What has been fetched ----

  const charts = new Map(); // slug -> promise of the whole chart
  function wholeChart(action, slug) {
    if (!charts.has(slug)) {
      const asked = action(SOURCE, "chart", { slug });
      charts.set(slug, asked);
      asked.catch(() => charts.delete(slug));
      while (charts.size > 24) charts.delete(charts.keys().next().value);
    }
    return charts.get(slug);
  }

  const savedOf = (keeper) => (Array.isArray(keeper?.settings.saved) ? keeper.settings.saved : []);

  // ---- One graph with everything that can be done to it ----
  //
  //   cards   what it is one of, for going on to the next
  //   more    fetches further cards onto the end of that list, or null
  //   keeper  the widget that keeps the saved graphs
  function explorer(target, context, { cards, at, more, keeper }) {
    const { action, ask, open, toast } = context;
    const view = element("div", "graph-view");
    const title = element("h3", "graph-view-title");
    const about = element("p", "graph-view-about");
    const pickedRow = element("div", "graph-view-picked");
    const shapesRow = element("div", "graph-view-shapes");
    const placesRow = element("div", "graph-view-places");
    // Dragged sideways it shows more places, and does not swipe the dashboard.
    placesRow.dataset.direct = "";
    const turnRow = element("div", "graph-view-buttons");
    const foot = element("div", "graph-view-foot");
    const time = element("div", "graph-view-time");
    const play = actionButton("", () => (picture.playing ? picture.pause() : picture.play()), "icon-button graph-play");
    const slider = element("input");
    slider.type = "range";
    slider.step = "any";
    slider.setAttribute("aria-label", "Year");
    const year = element("span", "graph-view-year");
    const picture = painter({
      onTime: (moment, label, ahead) => {
        slider.value = moment;
        year.textContent = ahead ? `${label}, projected` : label;
      },
      onPick: () => showPicked(),
    });
    const showPlay = () => {
      play.replaceChildren(icon(picture.playing ? "pause" : "play"));
      play.setAttribute("aria-label", picture.playing ? "Pause" : "Play through the years");
    };
    picture.node.addEventListener("graph-play", showPlay);
    slider.addEventListener("input", () => picture.seek(Number(slider.value)));
    time.append(play, slider, year);
    const ways = element("div", "graph-view-ways");
    ways.append(shapesRow, pickedRow, turnRow);
    view.append(title, about, picture.node, time, ways, placesRow, foot);
    target.replaceChildren(view);
    // On a page of its own the title is the page's.
    const heading = target.closest(".widget-detail")?.querySelector(".detail-header h2");
    if (heading) title.hidden = true;

    let place = null;
    let chart = null;

    function showPicked() {
      const parts = [];
      for (const [name, colour] of picture.shape === "bubbles" ? picture.regions() : []) {
        const key = element("span", "graph-key");
        const mark = element("i");
        mark.style.background = `var(--${colour})`;
        key.append(mark, element("span", "", name));
        parts.push(key);
      }
      for (const name of picture.picked) {
        const chip = actionButton(name, () => picture.pick(name), "button quiet graph-chip");
        chip.append(icon("x"));
        chip.setAttribute("aria-label", `Stop following ${name}`);
        parts.push(chip);
      }
      if (!picture.picked.size && chart.mode !== "parts" && chart.rows.length > 1) parts.push(element("span", "graph-hint", chart.mode === "bubbles" ? "Tap one to see where it has been" : "Tap one to follow it"));
      pickedRow.replaceChildren(...parts);
    }

    function showShape(shape, keep = true) {
      picture.show(chart, shape, { where: place, keep }).catch((error) => toast(error.message));
      const kinds = chart.shapes.map((name) => [name, name === "race" && chart.times.length < 5 ? "Ranking" : SHAPES[name].label]);
      shapesRow.replaceChildren(...(kinds.length > 1 ? [choice(kinds, shape, (picked) => showShape(picked))] : []));
      slider.min = 0;
      slider.max = chart.times.length - 1;
      time.hidden = !picture.canPlay();
      const names = chart.mode === "parts" ? Object.keys(chart.places) : [];
      placesRow.replaceChildren(
        ...(names.length > 1
          ? [
              choice(names.map((name) => [name, name]), place ?? names[0], (picked) => {
                place = picked;
                showShape(shape);
              }),
            ]
          : [])
      );
      showPlay();
      showPicked();
    }

    async function go(to) {
      if (to < 0) return;
      if (to >= cards.length && more) {
        await more().catch((error) => toast(error.message));
      }
      if (to >= cards.length) return toast("That was the last one.");
      at = to;
      const card = cards[at];
      (heading ?? title).textContent = card.title;
      about.textContent = card.subtitle ?? "";
      place = null;
      view.classList.add("waiting");
      try {
        const found = await wholeChart(action, card.slug);
        if (cards[at] !== card) return;
        chart = found;
      } catch (error) {
        view.classList.remove("waiting");
        about.textContent = error.message;
        return;
      }
      view.classList.remove("waiting");
      picture.picked.clear();
      about.textContent = [chart.subtitle, card.brief ? `${card.brief}.`.replace("..", ".") : ""].filter(Boolean).join(" ");
      showShape(chart.shapes.includes(card.shape) ? card.shape : chart.shapes[0], false);
      showFoot(card);
      if (picture.canPlay() && !["lines", "stream", "stripes"].includes(picture.shape)) setTimeout(() => cards[at] === card && !picture.picked.size && picture.play(), 900);
      // The next one is fetched while this one is looked at.
      if (cards[at + 1]) wholeChart(action, cards[at + 1].slug).catch(() => {});
      else if (more) more().catch(() => {});
    }

    function showFoot(card) {
      const kept = savedOf(keeper).some((one) => one.slug === card.slug);
      const save = actionButton(kept ? "Saved" : "Save", async () => {
        const before = savedOf(keeper);
        const saved = before.some((one) => one.slug === card.slug) ? before.filter((one) => one.slug !== card.slug) : [{ slug: card.slug, title: card.title, shape: picture.shape, still: Boolean(card.still), topic_label: card.topic_label ?? "" }, ...before].slice(0, SAVED_KEPT);
        await keeper.save({ saved });
        keeper.settings.saved = saved;
        showFoot(card);
      });
      save.prepend(icon(kept ? "bookmark-check" : "bookmark"));
      const way = (label, name, to, after) => {
        const button = actionButton(label, () => go(to));
        button[after ? "append" : "prepend"](icon(name));
        return button;
      };
      const previous = way("Back", "chevron-left", at - 1, false);
      previous.disabled = at === 0;
      turnRow.replaceChildren(...(keeper ? [save] : []), previous, way("Next graph", "chevron-right", at + 1, true));
      const buttons = element("div", "graph-view-buttons");
      buttons.append(
        actionButton("Ask Clank about it", () => ask(`Explain this graph to me in a few sentences: what it shows, why it looks the way it does, and one surprising thing about it. It is "${chart.title}" from Our World in Data (${chart.link}).`)),
        actionButton("Open its page", () => open(chart.link))
      );
      const small = element("p", "graph-view-source", [chart.source && `Data: ${chart.source}.`, `${CREDIT}.`, chart.note].filter(Boolean).join(" "));
      foot.replaceChildren(buttons, small);
    }
    return go(at);
  }

  const STYLES = `
    .graph-plot { position: relative; width: 100%; min-width: 0; min-height: 0; overflow: hidden; }
    .graph-plot canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    .graph-plot.graph-at-full canvas { touch-action: none; cursor: crosshair; }
    .graph-plot.graph-at-card canvas, .graph-plot.graph-at-tile canvas { pointer-events: none; }
    .graph-probe { position: absolute; visibility: hidden; }
    .graph-reading { position: absolute; z-index: 1; max-width: min(20rem, 70%); padding: 0.55rem 0.8rem; border: 1px solid var(--line); border-radius: 0.6rem; background: var(--overlay); color: var(--text); font-size: 0.85rem; pointer-events: none; }
    .graph-reading-name { font-weight: 600; }
    .graph-reading-row { display: flex; justify-content: space-between; gap: 0.9rem; color: var(--muted); }
    .graph-reading-row strong { color: var(--text); font-weight: 600; text-align: right; }

    .graph-day { display: flex; flex-direction: column; gap: 0.35rem; height: 100%; min-height: 0; }
    .graph-day-title { flex: none; display: -webkit-box; overflow: hidden; font-size: clamp(0.95rem, 4.6cqw, 1.35rem); font-weight: 600; line-height: 1.2; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .graph-day-foot { flex: none; overflow: hidden; color: var(--muted); font-size: 0.8rem; text-overflow: ellipsis; white-space: nowrap; }
    .graph-day .graph-plot { flex: 1; }

    .graph-view { display: flex; flex-direction: column; gap: 0.6rem; height: 100%; min-height: 27rem; }
    .graph-view > * { flex: none; margin: 0; }
    .graph-view-title { font-size: 1.35rem; font-weight: 600; line-height: 1.2; }
    .graph-view-about { display: -webkit-box; overflow: hidden; max-width: 95ch; margin-right: 3rem; color: var(--muted); font-size: 0.92rem; line-height: 1.4; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .graph-view-ways { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1.2rem; }
    .graph-view > .graph-plot { flex: 1 1 13rem; min-height: 13rem; transition: opacity 0.2s; }
    .graph-view.waiting > .graph-plot { opacity: 0.35; }
    .graph-view-picked { display: flex; flex-wrap: wrap; align-items: center; gap: 0.3rem 0.8rem; min-height: 1.9rem; color: var(--muted); font-size: 0.85rem; }
    .graph-key { display: inline-flex; align-items: center; gap: 0.4rem; }
    .graph-key i { width: 0.7rem; height: 0.7rem; border-radius: 50%; }
    .graph-chip { display: inline-flex; align-items: center; gap: 0.35rem; padding: 0.2rem 0.7rem; }
    .graph-chip svg { width: 0.9em; height: 0.9em; }
    .graph-view-time { display: flex; align-items: center; gap: 0.8rem; }
    .graph-view-time[hidden] { display: none; }
    .graph-view-time input { flex: 1; min-width: 0; height: 36px; accent-color: var(--accent); }
    .graph-view-year { min-width: 4.2rem; font-weight: 600; font-variant-numeric: tabular-nums; text-align: right; }
    .graph-view-shapes:empty, .graph-view-places:empty { display: none; }
    .graph-view-buttons { display: flex; flex-wrap: wrap; gap: 0.5rem; }
    .graph-view-buttons .button { display: inline-flex; align-items: center; gap: 0.4rem; }
    .graph-view-buttons svg { width: 1.05em; height: 1.05em; }
    .graph-view-buttons .button:disabled { opacity: 0.4; }
    .graph-view-ways .graph-view-picked { flex: 1 1 12rem; }
    .graph-view-places { overflow-x: auto; scrollbar-width: none; }
    .graph-view-places .choice { flex-wrap: nowrap; width: max-content; max-width: none; white-space: nowrap; }
    .graph-view-foot { display: flex; align-items: center; gap: 0.5rem 1.2rem; }
    .graph-view-foot .graph-view-buttons { flex: none; }
    .graph-view-source { flex: 1; min-width: 0; overflow: hidden; margin: 0; color: var(--muted); font-size: 0.75rem; text-overflow: ellipsis; white-space: nowrap; }

    .graph-wall { display: flex; flex-direction: column; gap: 0.8rem; height: 100%; min-height: 0; }
    .graph-wall-top { flex: none; display: flex; flex-wrap: wrap; align-items: center; gap: 0.6rem; }
    .graph-wall-top .choice { flex: 1 1 22rem; }
    .graph-wall-find { display: flex; gap: 0.5rem; }
    .graph-wall-find .text-input { width: 11rem; }
    .graph-wall-find .button { display: inline-flex; align-items: center; gap: 0.4rem; }
    .graph-wall-find svg { width: 1.05em; height: 1.05em; }
    .graph-wall-cards { flex: 1; display: grid; grid-template-columns: repeat(auto-fill, minmax(17rem, 1fr)); grid-auto-rows: 14.5rem; gap: 0.8rem; min-height: 0; overflow-y: auto; overscroll-behavior: contain; }
    .graph-card { display: flex; flex-direction: column; gap: 0.5rem; min-width: 0; padding: 0.8rem 0.9rem; border: 1px solid var(--line); border-radius: 0.8rem; background: color-mix(in srgb, var(--overlay) 45%, transparent); color: var(--text); font: inherit; text-align: left; cursor: pointer; }
    .graph-card-title { flex: none; display: -webkit-box; overflow: hidden; font-size: 0.95rem; font-weight: 600; line-height: 1.25; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .graph-card .graph-plot { flex: 1; }
    .graph-card-foot { flex: none; display: flex; justify-content: space-between; gap: 0.6rem; color: var(--muted); font-size: 0.75rem; }
    .graph-card.coming { opacity: 0.45; cursor: default; }
    .graph-wall-cards > .message { grid-column: 1 / -1; }

    .graph-pictures { display: flex; align-items: flex-start; gap: 0.8rem; height: 100%; overflow-y: auto; overscroll-behavior: contain; }
    .graph-pictures-column { flex: 1; display: grid; gap: 0.8rem; min-width: 0; }
    .graph-picture { display: grid; gap: 0.35rem; width: 100%; min-width: 0; padding: 0; border: 0; background: none; color: var(--text); font: inherit; text-align: left; cursor: pointer; }
    .graph-picture canvas { display: block; width: 100%; height: auto; border-radius: 0.6rem; background: var(--overlay); }
    .graph-picture-title { display: -webkit-box; overflow: hidden; font-size: 0.9rem; font-weight: 600; line-height: 1.25; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    .graph-picture-from { color: var(--muted); font-size: 0.75rem; }
    .graph-sheet { display: grid; align-content: start; gap: 0.6rem; }
    .graph-sheet-picture { overflow: auto; max-height: 58vh; border-radius: 0.6rem; background: var(--overlay); text-align: center; }
    .graph-sheet-picture img { max-width: 100%; max-height: 58vh; vertical-align: middle; cursor: zoom-in; }
    .graph-sheet-picture.near img { max-width: none; max-height: none; width: 220%; cursor: zoom-out; }
    .graph-sheet p { max-width: 75ch; margin: 0; }
    .graph-famous { display: flex; flex-direction: column; gap: 0.4rem; height: 100%; min-height: 0; }
    .graph-famous-picture { flex: 1; min-height: 0; overflow: hidden; border-radius: 0.6rem; background: var(--overlay); }
    .graph-famous-picture canvas { display: block; width: 100%; height: 100%; object-fit: cover; object-position: 50% 30%; }
    .graph-famous-name { flex: none; overflow: hidden; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
    .graph-famous-by { flex: none; overflow: hidden; color: var(--muted); font-size: 0.8rem; text-overflow: ellipsis; white-space: nowrap; }
  `;

  // ---- One of the day's graphs ----

  registerWidget("graph-of-the-day", {
    name: "Graph of the day",
    description: "One of the day's graphs, new every morning, from Our World in Data. Several on a page show different ones.",
    accent: "var(--teal)",
    title: "",
    size: [4, 4],
    settings: [
      { key: "pick", label: "Which of the day's (1 is the main one)", type: "number", default: 1, min: 1, max: 8 },
      { key: "plays", label: "Play it through the years now and then", type: "toggle", default: false },
    ],
    styles: STYLES,
    render(context) {
      const { body, settings, refresh, load, action, maximized, kept } = context;
      let shown = null;
      let picture = null;
      let playedAt = 0;
      refresh(600, async () => {
        const { picks } = await load(SOURCE);
        const at = limit((Number(settings.pick) || 1) - 1, 0, picks.length - 1);
        const card = picks[at];
        if (!card) throw new Error("There are fewer graphs than that today.");
        if (shown === card.slug) return;
        shown = card.slug;
        if (maximized) return explorer(body, context, { cards: picks, at, keeper: kept("graph-wall") });
        const chart = await wholeChart(action, card.slug);
        const wrap = element("div", "graph-day");
        picture = painter({ size: "tile" });
        wrap.append(element("div", "graph-day-title", card.title), picture.node, element("div", "graph-day-foot", card.brief || card.subtitle || card.topic_label));
        body.replaceChildren(wrap);
        await picture.show(chart, card.shape);
      });
      if (maximized || !settings.plays) return;
      const again = () => {
        if (!picture?.chart || !isOnScreen() || Date.now() - playedAt < REPLAY_MS) return;
        playedAt = Date.now();
        picture.play();
      };
      refresh(5, async () => again());
    },
  });

  // ---- The wall ----

  // What each choice of topic has shown so far, so that coming back to the
  // wall finds it as it was.
  const decks = new Map();

  registerWidget("graph-wall", {
    name: "Wall of graphs",
    description: "Thousands of graphs to browse by topic, in a new order every day. It also keeps the ones you save.",
    accent: "var(--mauve)",
    title: "",
    size: [12, 8],
    settings: [
      { key: "topic", label: "Topic it starts on", type: "text", default: "all" },
      { key: "saved", type: "hidden", default: [] },
    ],
    styles: "",
    render(context) {
      const { body, settings, refresh, load, action, detail, save, toast } = context;
      const keeper = { settings, save };
      let topic = settings.topic || "all";
      let words = "";
      let turn = 0;
      let day = null;
      let built = null;

      const deckNow = () => {
        const key = words ? `find ${words}` : `${topic} ${day.date} ${turn}`;
        if (!decks.has(key)) decks.set(key, { cards: [], next: 0, busy: null });
        while (decks.size > 12) decks.delete(decks.keys().next().value);
        return decks.get(key);
      };

      function fetchMore(deck) {
        if (deck.next === null || deck.cards.length >= CARDS_HELD) return Promise.resolve();
        const asked = words ? action(SOURCE, "search", { words }) : action(SOURCE, "deck", { topic, seed: `${day.date} ${turn}`, at: deck.next });
        deck.busy ??= asked
          .then((answer) => {
            deck.cards.push(...answer.cards);
            deck.next = answer.next;
          })
          .finally(() => (deck.busy = null));
        return deck.busy;
      }

      function draw() {
        const wrap = element("div", "graph-wall");
        const top = element("div", "graph-wall-top");
        const list = element("div", "graph-wall-cards");
        const topics = [["all", "Everything"], ...day.topics, ["saved", "Saved"]];
        top.append(
          choice(topics, words ? null : topic, (picked) => {
            topic = picked;
            words = "";
            draw();
          })
        );
        const find = element("form", "graph-wall-find");
        const input = element("input", "text-input");
        input.type = "search";
        input.maxLength = 80;
        input.placeholder = "Find a graph";
        input.value = words;
        input.setAttribute("aria-label", "Find a graph");
        find.append(input);
        find.addEventListener("submit", (event) => {
          event.preventDefault();
          words = input.value.trim();
          input.blur();
          draw();
        });
        const shuffle = actionButton("Shuffle", () => {
          turn += 1;
          words = "";
          if (topic === "saved") topic = "all";
          draw();
        });
        shuffle.prepend(icon("shuffle"));
        find.append(shuffle);
        top.append(find);
        wrap.append(top, list);
        body.replaceChildren(wrap);
        built = list;
        if (topic === "saved" && !words) return drawSaved(list);

        const deck = deckNow();
        let drawn = 0;
        const fill = () => {
          list.querySelectorAll(".coming, .message").forEach((node) => node.remove());
          for (; drawn < deck.cards.length; drawn += 1) list.append(cardFor(deck.cards[drawn], deck.cards, drawn, () => fetchMore(deck).then(() => built === list && fill())));
        };
        const more = async () => {
          if (deck.busy && drawn < deck.cards.length) return;
          if (deck.next === null || deck.cards.length >= CARDS_HELD) return;
          if (!list.querySelector(".coming")) for (let at = 0; at < 3; at += 1) list.append(element("div", "graph-card coming"));
          try {
            await fetchMore(deck);
          } catch (error) {
            if (built === list) {
              fill();
              list.append(message(error.message));
            }
            return;
          }
          if (built !== list) return;
          fill();
          if (!deck.cards.length) list.append(message(words ? `Nothing found for "${words}".` : "Nothing here today."));
          // Until the wall is full, and a little over.
          else if (list.scrollHeight < list.clientHeight + 200) more();
        };
        list.addEventListener("scroll", () => {
          if (list.scrollTop + list.clientHeight > list.scrollHeight - 700) more();
        }, { passive: true });
        fill();
        if (!deck.cards.length || list.scrollHeight < list.clientHeight + 200) more();
      }

      function drawSaved(list) {
        const saved = savedOf(keeper);
        if (!saved.length) return list.append(message("Nothing saved yet. Open a graph and press Save to keep it here."));
        saved.forEach((card, at) => list.append(cardFor(card, saved, at, null)));
      }

      function cardFor(card, cards, at, more) {
        const button = actionButton("", () => detail(card.title, (content) => explorer(content, context, { cards, at, more, keeper })), "graph-card");
        const picture = painter({ size: "card" });
        const foot = element("div", "graph-card-foot");
        foot.append(element("span", "", card.topic_label ?? ""), element("span", "", card.still && card.shape === "race" ? "Ranking" : SHAPES[card.shape]?.label ?? ""));
        button.append(element("div", "graph-card-title", card.title), picture.node, foot);
        Promise.resolve(card.chart ?? wholeChart(action, card.slug))
          .then((chart) => picture.show(chart, card.shape))
          .catch((error) => picture.node.replaceChildren(message(error.message)));
        return button;
      }

      refresh(600, async () => {
        const found = await load(SOURCE);
        if (day?.date === found.date && built?.isConnected) return;
        day = found;
        turn = 0;
        draw();
      });
    },
  });

  // ---- What others have drawn ----

  const dayText = (seconds) => new Date(seconds * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric" });

  // A picture filling the page, nearer with a tap, with what is said of it.
  function pictureSheet(content, { open, ask }, things, at) {
    const show = (to) => {
      at = (to + things.length) % things.length;
      const thing = things[at];
      const sheet = element("div", "graph-sheet");
      const frame = element("div", "graph-sheet-picture");
      frame.dataset.direct = "";
      const image = element("img");
      image.alt = thing.title;
      image.src = thing.picture;
      image.referrerPolicy = "no-referrer";
      image.addEventListener("click", () => frame.classList.toggle("near"));
      frame.append(image);
      const buttons = element("div", "graph-view-buttons");
      buttons.append(actionButton("Previous", () => show(at - 1)), actionButton("Next", () => show(at + 1)));
      if (thing.link) buttons.append(actionButton("Open its page", () => open(thing.link)));
      buttons.append(actionButton("Ask Clank about it", () => ask(`Tell me about this visualization in a few sentences: "${thing.title}"${thing.from ? `, ${thing.from}` : ""}${thing.link ? ` (${thing.link})` : ""}.`)));
      const heading = content.closest(".widget-detail")?.querySelector(".detail-header h2");
      if (heading) heading.textContent = thing.title;
      else sheet.append(element("h3", "graph-view-title", thing.title));
      sheet.append(element("div", "graph-picture-from", [thing.from, thing.when].filter(Boolean).join(", ")), frame);
      if (thing.words) sheet.append(element("p", "", thing.words));
      sheet.append(buttons);
      content.replaceChildren(sheet);
      content.scrollTop = 0;
    };
    show(at);
  }

  // Pictures in columns, each as tall as it is, dealt across so that the
  // newest are along the top.
  function pictureWall(body, context, things) {
    const wall = element("div", "graph-pictures");
    const count = Math.max(Math.floor((body.clientWidth || 800) / 270), 1);
    const columns = Array.from({ length: count }, () => element("div", "graph-pictures-column"));
    things.forEach((thing, at) => {
      const button = actionButton("", () => context.detail(thing.title, (content) => pictureSheet(content, context, things, at)), "graph-picture");
      button.append(smallPicture(thing.picture, 520), element("div", "graph-picture-title", thing.title), element("div", "graph-picture-from", [thing.from, thing.when].filter(Boolean).join(", ")));
      columns[at % count].append(button);
    });
    wall.append(...columns);
    body.replaceChildren(wall);
  }

  registerWidget("graph-gallery", {
    name: "Gallery of visualizations",
    description: "The newest charts and maps from sites that make good ones, as a wall of pictures.",
    accent: "var(--peach)",
    title: "New around the web",
    size: [8, 8],
    settings: [
      { key: "sources", label: "Feeds", type: "sources", kind: "feed", default: [] },
      { key: "each", label: "How many from each", type: "number", default: 8, min: 1, max: 20 },
    ],
    styles: "",
    render(context) {
      const { body, settings, refresh, load } = context;
      let shown = "";
      refresh(1800, async () => {
        const feeds = await Promise.allSettled((settings.sources ?? []).map((name) => load(name)));
        const things = [];
        for (const [index, feed] of feeds.entries()) {
          if (feed.status !== "fulfilled") continue;
          const items = feed.value.items.filter((item) => item.image && item.title);
          for (const item of items.slice(0, Number(settings.each) || 8)) {
            things.push({ title: item.title, picture: item.image, link: item.link, words: item.summary, at: item.published ?? 0, when: item.published ? dayText(item.published) : "", from: feed.value.title.split(/ [-–|•] /)[0].slice(0, 60) || settings.sources[index] });
          }
        }
        if (!things.length) throw new Error(settings.sources?.length ? "None of the sites answered." : "Pick some feeds in this widget's settings.");
        things.sort((a, b) => b.at - a.at);
        const key = things.map((thing) => thing.picture).join();
        if (key === shown) return;
        shown = key;
        pictureWall(body, context, things);
      });
    },
  });

  registerWidget("graph-famous", {
    name: "A famous graph",
    description: "One of history's great graphs and maps, another each day, and all of them when it fills the screen.",
    accent: "var(--yellow)",
    title: "A famous one",
    size: [4, 4],
    // `items`, written in the layout, is the graphs themselves: a list of
    // { title, year, by, picture, link, words }.
    settings: [],
    styles: "",
    render(context) {
      const { body, settings, refresh, maximized } = context;
      const things = (settings.items ?? []).map((item) => ({ ...item, from: item.by, when: String(item.year ?? "") }));
      let shown = null;
      refresh(600, async () => {
        if (!things.length) throw new Error("There are no graphs in this widget's list.");
        const now = new Date();
        const at = Math.round(new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime() / 86400000) % things.length;
        if (shown === at) return;
        shown = at;
        const turned = [...things.slice(at), ...things.slice(0, at)];
        if (maximized) return pictureWall(body, context, turned);
        const wrap = element("div", "graph-famous");
        const frame = element("div", "graph-famous-picture");
        frame.append(smallPicture(turned[0].picture, 800));
        wrap.append(frame, element("div", "graph-famous-name", turned[0].title), element("div", "graph-famous-by", `${turned[0].from}, ${turned[0].when}`));
        body.replaceChildren(wrap);
      });
    },
  });
}
