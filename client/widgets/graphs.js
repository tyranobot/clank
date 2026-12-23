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
  // Which way each shape can be looked at closer: along its scale, or both
  // ways. A race has nothing nearer to show.
  const ZOOMS = { map: "both", bubbles: "both", lines: "across", stream: "across", stripes: "across", swarm: "across" };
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

  function numberText(value, chart, { long = false, unit = chart.unit, short = chart.short_unit, finer = 0 } = {}) {
    const size = Math.abs(value);
    const options = size >= 1e4 && !(long && size < 1e6) ? { notation: "compact", maximumFractionDigits: (long ? 2 : 1) + finer } : { maximumSignificantDigits: (long ? 4 : 3) + finer };
    const text = new Intl.NumberFormat("en-US", options).format(value);
    if (short?.startsWith("$")) return `${value < 0 ? "-" : ""}$${text.replace("-", "")}`;
    if (short === "%" || unit === "%") return `${text}%`;
    return long && unit && unit.length <= 34 ? `${text} ${unit}` : text;
  }

  // The numbers along a scale, with as many figures as tell them apart.
  function markTexts(marks, chart, options = {}) {
    let texts = [];
    for (let finer = 0; finer < 5; finer += 1) {
      texts = marks.map((mark) => numberText(mark, chart, { ...options, finer }));
      if (new Set(texts).size === texts.length) break;
    }
    return new Map(marks.map((mark, at) => [mark, texts[at]]));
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
      return Object.assign(place, { low, high, from, to, log, back: (at) => low + ((at - from) / (to - from || 1)) * span, marks: (count) => niceMarks(low, high, count) });
    }
    const [first, last] = [Math.log10(low), Math.log10(high)];
    const place = (value) => (value <= low ? from : from + ((Math.log10(value) - first) / (last - first || 1)) * (to - from));
    const marks = (count) => {
      const found = [];
      for (let power = Math.ceil(first - 1e-9); power <= last + 1e-9; power += 1) found.push(10 ** power);
      const every = Math.ceil(found.length / Math.max(count, 2));
      return found.filter((mark, index) => index % every === 0);
    };
    return Object.assign(place, { low, high, from, to, log, back: (at) => 10 ** (first + ((at - from) / (to - from || 1)) * (last - first)), marks });
  }

  // The same scale with only a part of its length in view: from the share
  // `begins` of it, made `times` as long.
  function nearer(whole, times, begins) {
    const { from, to, log } = whole;
    const long = to - from;
    const place = (value) => from + ((whole(value) - from) / long - begins) * times * long;
    const [low, high] = [whole.back(from + begins * long), whole.back(from + (begins + 1 / times) * long)];
    const marks = (count) => {
      if (!log) return niceMarks(low, high, count);
      // Between two tens there are twos and fives, and between those anything.
      const found = [];
      for (let power = Math.floor(Math.log10(low)); power <= Math.log10(high); power += 1) found.push(...[1, 2, 5].map((part) => part * 10 ** power));
      const seen = found.filter((mark) => mark >= low && mark <= high);
      const tens = seen.filter((mark) => Number.isInteger(Math.round(Math.log10(mark) * 1e6) / 1e6));
      const best = [tens, seen].find((some) => some.length >= 3);
      if (!best) return niceMarks(low, high, count);
      return best.filter((mark, index) => index % Math.ceil(best.length / Math.max(count, 2)) === 0);
    };
    return Object.assign(place, { low, high, from, to, log, marks });
  }

  const onlyTens = (marks) => marks.every((mark) => Math.abs(Math.log10(mark) - Math.round(Math.log10(mark))) < 1e-6);

  // Where Clank may be asked to look on a map, beyond the countries by name:
  // the degrees west, south, east and north of each.
  const PARTS_OF_THE_WORLD = {
    europe: [-11, 35, 41, 70],
    "western europe": [-10, 36, 17, 60],
    "eastern europe": [13, 40, 41, 60],
    scandinavia: [4, 54, 32, 71],
    balkans: [13, 35, 30, 48],
    mediterranean: [-7, 29, 37, 47],
    asia: [38, -9, 146, 55],
    "east asia": [98, 19, 146, 52],
    "southeast asia": [92, -10, 141, 28],
    "south asia": [60, 5, 98, 38],
    "central asia": [46, 34, 88, 56],
    "middle east": [25, 12, 64, 43],
    africa: [-18, -35, 52, 38],
    "north africa": [-17, 14, 37, 38],
    "west africa": [-18, 3, 16, 25],
    "east africa": [28, -13, 52, 18],
    "southern africa": [11, -35, 41, -8],
    "north america": [-140, 13, -53, 62],
    "central america": [-93, 6, -76, 19],
    caribbean: [-86, 9, -59, 28],
    "latin america": [-112, -54, -34, 31],
    "south america": [-82, -55, -34, 13],
    americas: [-150, -54, -34, 65],
    oceania: [112, -46, 179, 0],
  };
  const ALSO_CALLED = { usa: "united states", us: "united states", america: "united states", "united states of america": "united states", uk: "united kingdom", britain: "united kingdom", "great britain": "united kingdom", england: "united kingdom", holland: "netherlands", "czech republic": "czechia", burma: "myanmar", "ivory coast": "cote d'ivoire" };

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
  //   turnTo  draws the same chart in another shape, for when Clank is asked
  //           for a nearer look that only another shape can give
  function painter({ size = "full", onTime, onPick, turnTo } = {}) {
    const node = element("div", `graph-plot graph-at-${size}`);
    const canvas = element("canvas");
    const probe = element("i", "graph-probe");
    const reading = element("div", "graph-reading");
    reading.hidden = true;
    node.append(canvas, probe, reading);
    const pen = canvas.getContext("2d");
    // `near` is the part in view: `times` as large as the whole, beginning at
    // the shares x and y of it. Null for the whole.
    const me = { node, at: 0, playing: false, picked: new Set(), chart: null, shape: "", near: null };
    // The part of the canvas that is zoomed, without its scales and names.
    let area = null;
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

    // ---- The part in view ----

    const closer = (whole, along = "x") => (me.near ? nearer(whole, me.near.times, me.near[along]) : whole);
    const markArea = (left, right, top, bottom) => (area = { left, right, top, bottom });
    // Keep what is drawn next inside the part that is zoomed.
    function within(draw) {
      if (!me.near) return draw();
      pen.save();
      pen.beginPath();
      pen.rect(area.left, area.top, area.right - area.left, area.bottom - area.top);
      pen.clip();
      draw();
      pen.restore();
    }
    // A moment's place among the chart's times, which may be between two.
    function placeOf(time) {
      const { times } = me.chart;
      let at = times.length - 1;
      while (at > 0 && times[at] > time) at -= 1;
      return at < times.length - 1 ? at + limit((time - times[at]) / (times[at + 1] - times[at]), 0, 1) : at;
    }
    const timeAt = (at) => mix(me.chart.times[Math.floor(at)], me.chart.times[Math.min(Math.floor(at) + 1, me.chart.times.length - 1)], at % 1);
    // The first and last places in view of a chart over time.
    function stretch() {
      const { times } = me.chart;
      if (!me.near) return [data.begin, times.length - 1];
      const [first, long] = [times[data.begin], times.at(-1) - times[data.begin]];
      return [me.near.x, me.near.x + 1 / me.near.times].map((share) => placeOf(first + share * long));
    }
    // What a row comes to between two places, the ends included.
    const valuesIn = (row, [from, to]) => [valueAt(row.full, from), ...row.full.slice(Math.ceil(from), Math.floor(to) + 1), valueAt(row.full, to)].filter(isNumber);

    // What runs along the foot of a chart over time.
    function timeAxis(across, bottom) {
      const { times, labels } = me.chart;
      const room = Math.max(Math.floor((across.to - across.from) / 90), 1);
      const [first, last] = me.near ? [across.low, across.high] : [times[data.begin], times.at(-1)];
      let marks = niceMarks(first, last, room).filter((mark) => Number.isInteger(mark));
      if (marks.length < 2) {
        const there = me.near ? times.filter((time) => time >= first && time <= last) : [];
        marks = there.length > 1 ? there.filter((time, at) => at % Math.ceil(there.length / room) === 0) : [times[data.begin], times.at(-1)];
      }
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
        markArea(0, width, 0, height - foot);
        if (paths?.key !== key) {
          paths = { key, by: new Map(), boxes: new Map(), place: ([x, y]) => [left + (x - EARTH.left) * scaled, top + (EARTH.top - y) * scaled] };
          for (const [code, rings] of Object.entries(shapesOf)) {
            const path = new Path2D();
            paths.boxes.set(code, boxOf(rings, paths.place));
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
        const times = me.near?.times ?? 1;
        const [aside, down] = me.near ? [-me.near.x * times * width, -me.near.y * times * (height - foot)] : [0, 0];
        pen.save();
        if (me.near) {
          pen.beginPath();
          pen.rect(0, 0, width, height - foot);
          pen.clip();
          pen.translate(aside, down);
          pen.scale(times, times);
        }
        for (const [code, path] of paths.by) {
          const row = values.get(code);
          const value = row ? valueAt(row.full, me.at) : null;
          pen.fillStyle = isNumber(value) ? blend(paint.nothing, shadeOf(value), arrived) : paint.nothing;
          pen.fill(path);
          pen.strokeStyle = paint.surface;
          pen.lineWidth = (card ? 0.5 : 0.8) / times;
          pen.stroke(path);
          if (row) spots.push({ row, path, times, aside, down });
          if (row && me.picked.has(row.name)) marked.push(path);
        }
        for (const path of marked) {
          pen.strokeStyle = paint.text;
          pen.lineWidth = 2 / times;
          pen.stroke(path);
        }
        pen.restore();
        if (card) return;
        if (times > 1.6) nameCountries(values, ([x, y]) => [x * times + aside, y * times + down], height - foot);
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
        // Near, the scale is as tall as the lines with names are there.
        const shown = stretch();
        const there = me.near ? marked.flatMap((row) => valuesIn(row, shown)).filter((value) => !log || value > 0) : [];
        if (there.length) {
          const [least, most] = [Math.min(...there), Math.max(...there)];
          const room = (most - least) * 0.06 || Math.abs(most) * 0.05 || 1;
          [low, high] = log ? [least / 1.12, most * 1.12] : [least >= 0 ? Math.max(least - room, 0) : least - room, most + room];
        } else if (log) low = data.least;
        else if (low > 0 && low < high * 0.5) low = 0;
        const foot = card ? 4 : 28;
        const names = card ? 0 : Math.min(Math.max(...marked.map((row) => wide(row.name, 12, 600)), 0) + 16, width * 0.3);
        const roof = me.near ? 48 : 12;
        const up = me.near ? nearer(scale(low, high, height - foot, roof, log), 1, 0) : scale(low, high, height - foot, roof, log);
        const marks = card ? [] : up.marks(Math.max(Math.floor(height / 50), 3));
        const texts = markTexts(marks, me.chart);
        const side = card ? 2 : Math.max(...marks.map((mark) => wide(texts.get(mark))), 20) + 10;
        const across = closer(scale(times[data.begin], times.at(-1), side, width - names - 6, false));
        markArea(side, across.to, 0, height - foot);
        for (const mark of marks) {
          line(side, up(mark), across.to, up(mark));
          say(texts.get(mark), side - 8, up(mark), { colour: paint.muted, align: "right" });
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
          within(() => {
            for (const row of others) {
              trace(row, paint.quiet, 1);
              spots.push({ row, line: [across, up] });
            }
          });
          pen.globalAlpha = 1;
        }
        const ends = [];
        for (const row of [...marked].reverse()) {
          const colour = colourOf(row);
          let end = null;
          within(() => (end = trace(row, colour, card ? 1.75 : 2.25)));
          spots.push({ row, line: [across, up] });
          if (me.near) end = endInView(row, last, shown, across, up, log);
          if (end) {
            if (!card) dot(...end, 4.5, colour);
            ends.push({ row, x: end[0], y: end[1], at: end[1] });
          }
        }
        if (card) return;
        // Names at the ends, moved apart where they would touch.
        keepApart(ends, me.near ? roof : 8, height - foot - 4);
        for (const end of ends) say(end.row.name, me.near ? across.to + 9 : end.x + 9, end.at, { weight: 600, most: names - 6 });
        if (log && onlyTens(marks)) say("each step up is ten times more", side + 6, 8, { points: 11, colour: paint.muted });
        if (me.at < times.length - 1.01) bigYear(across.to, height - foot - 10);
        reach(across, up, spots);
      },

      stream() {
        const { times } = me.chart;
        const rows = streaming();
        const foot = card ? 0 : 28;
        const totals = times.map((time, at) => rows.reduce((sum, row) => sum + Math.max(row.full[at] ?? 0, 0), 0));
        const shown = stretch();
        const roofed = me.near ? totals.slice(Math.floor(shown[0]), Math.ceil(shown[1]) + 1) : totals;
        const up = scale(0, Math.max(...roofed, 1e-12), height - foot, card ? 2 : me.near ? 48 : 12, false);
        const marks = card ? [] : up.marks(Math.max(Math.floor(height / 55), 3));
        const side = card ? 0 : Math.max(...marks.map((mark) => wide(numberText(mark, me.chart))), 20) + 10;
        const names = card ? 0 : Math.min(Math.max(...rows.map((row) => wide(row.name, 12, 600)), 0) + 14, width * 0.28);
        const across = closer(scale(times[data.begin], times.at(-1), side, width - names, false));
        markArea(side, across.to, 0, height - foot);
        const base = times.map(() => 0);
        const last = card ? times.length - 1 : mix(data.begin, me.at, ease(arrived));
        const till = Math.max(Math.ceil(last), 1);
        // How far along it is drawn, and where its names stand.
        const x = Math.min(across(timeAt(last)), across.to);
        pen.save();
        pen.beginPath();
        pen.rect(side, 0, Math.max(x - side, 0), height - foot);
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
          const at = Math.min(Math.round(Math.min(last, shown[1])), times.length - 1);
          ends.push({ row, y: (up(floor[at]) + up(roof[at])) / 2, tall: up(floor[at]) - up(roof[at]) });
        }
        pen.restore();
        if (card) return;
        for (const mark of marks) say(numberText(mark, me.chart), side - 8, up(mark), { colour: paint.muted, align: "right" });
        timeAxis(across, height - foot);
        // Every band is named, the thickest where they are and the rest near.
        keepApart(ends, me.near ? 48 : 8, height - foot - 6);
        for (const end of ends) {
          pen.fillStyle = colourOf(end.row);
          pen.fillRect(x + 5, end.at - 5, 4, 10);
          say(end.row.name, x + 13, end.at, { weight: 600, most: names - 14 });
        }
        if (me.chart.projected_from && !card) {
          const turn = across(times[me.chart.projected_from]);
          within(() => {
            line(turn, 12, turn, height - foot, paint.muted, 1);
            say("projected", turn + 5, 14, { points: 11, colour: paint.muted });
          });
        }
        reach(across, up, spots);
      },

      stripes() {
        const { times } = me.chart;
        const foot = card ? 0 : 26;
        const roof = me.near ? 44 : 0;
        const tall = card ? 13 : 22;
        const count = Math.min(Math.max(Math.floor((height - foot - roof) / tall), 1), data.singles.length, card ? 10 : 24);
        const marked = data.rows.filter((row) => me.picked.has(row.name));
        const rows = [...marked, ...data.singles.filter((row) => !marked.includes(row))].slice(0, count);
        const end = me.chart.projected_from ? me.chart.projected_from - 1 : times.length - 1;
        const last = (row) => valueAt(row.full, end) ?? row.full.findLast(isNumber) ?? -Infinity;
        rows.sort((a, b) => last(b) - last(a));
        const names = card ? 0 : Math.min(Math.max(...rows.map((row) => wide(row.name)), 0) + 10, width * 0.3);
        const slot = (height - foot - roof) / rows.length;
        const cell = ((width - names) / times.length) * (me.near?.times ?? 1);
        const begins = names - (me.near?.x ?? 0) * cell * times.length;
        markArea(names, width, 0, height - foot);
        const shown = card ? times.length : (me.at + 1) * arrived;
        spots = [];
        rows.forEach((row, index) => {
          const y = roof + index * slot;
          within(() => {
            for (let at = 0; at < Math.min(times.length, shown); at += 1) {
              const x = begins + at * cell;
              if (x + cell < names || x > width) continue;
              const value = row.full[at];
              pen.fillStyle = isNumber(value) ? shadeOf(value) : paint.nothing;
              pen.fillRect(x, y + (card ? 0.5 : 1), Math.ceil(cell + 0.4), slot - (card ? 1 : 2));
            }
          });
          if (!card) say(row.name, names - 8, y + slot / 2, { align: "right", most: names - 10, weight: me.picked.has(row.name) ? 700 : 400, rim: false });
          spots.push({ row, cells: [begins, y, cell, slot] });
        });
        if (card) return;
        const across = (time) => {
          const at = times.findIndex((one) => one >= time);
          return begins + ((at < 0 ? times.length - 1 : at) + 0.5) * cell;
        };
        const seen = times.filter((time) => across(time) > names && across(time) < width);
        timeAxis(Object.assign(across, { from: names, to: width, low: seen[0], high: seen.at(-1) }), height - foot);
      },

      swarm() {
        const foot = card ? 4 : 44;
        const [low, high] = data.steep ? [data.least, data.high] : [data.low, data.high];
        const pad = card ? 8 : 18;
        const whole = scale(low, high, pad, width - pad, data.steep);
        const across = closer(whole);
        markArea(pad, width - pad, 0, height - foot);
        const room = (height - foot) / 2 - (card ? 4 : 18);
        const radius = swarmRadius(whole, room, limit(Math.sqrt((width * (height - foot)) / (data.singles.length * (card ? 26 : 20))), 2.5, card ? 5 : 11));
        // Near, the dots are where they were in the pile, further along.
        const [here, next] = [swarmAt(Math.floor(me.at), whole, radius), swarmAt(Math.min(Math.floor(me.at) + 1, me.chart.times.length - 1), whole, radius)];
        const middle = (height - foot) / 2 + (card ? 0 : 6);
        const share = me.at - Math.floor(me.at);
        if (!card) {
          const marks = across.marks(Math.floor(width / 100));
          const texts = markTexts(marks, me.chart);
          for (const mark of marks) {
            line(across(mark), 22, across(mark), height - foot);
            say(texts.get(mark), limit(across(mark), 16, width - 16), height - foot + 14, { colour: paint.muted, align: "center" });
          }
          if (data.steep && data.low <= 0 && !me.near) say("0", pad, height - foot + 14, { colour: paint.muted, align: "center" });
          say(`${me.chart.measure || me.chart.title}${data.steep && onlyTens(marks) ? ". Each step is ten times more" : ""}`, width / 2, height - 10, { points: 12, colour: paint.muted, align: "center", most: width - 20 });
        }
        spots = [];
        const labels = [];
        const known = data.singles.filter((row) => {
          const value = valueAt(row.full, me.at);
          return isNumber(value) && (!me.near || (value >= across.low && value <= across.high));
        });
        const ranked = [...known].sort((a, b) => valueAt(a.full, me.at) - valueAt(b.full, me.at));
        const named = new Set(me.picked.size ? me.picked : me.near && known.length < 46 ? known.map((row) => row.name) : [ranked[0]?.name, ranked.at(-1)?.name, ranked[Math.floor(ranked.length / 2)]?.name, ...data.singles.slice(0, 4).map((row) => row.name)]);
        const spread = Math.max(...[...here.values(), ...next.values()].map((spot) => Math.abs(spot)), 1);
        // Nearer, the dots are larger too, as far as the pile leaves room.
        const grown = limit(Math.min(Math.sqrt(me.near?.times ?? 1), room / (spread + radius), 11 / radius), 1, 4);
        const large = radius * grown;
        const squeeze = Math.min(grown, (room - large) / spread);
        for (const row of known) {
          const x = across(valueAt(row.full, me.at));
          const y = middle + mix(here.get(row.name) ?? next.get(row.name) ?? 0, next.get(row.name) ?? here.get(row.name) ?? 0, share) * squeeze * ease(arrived);
          const special = named.has(row.name);
          if (!special) pen.globalAlpha = me.picked.size ? 0.4 : 0.75;
          dot(x, y, large, paint.accent);
          pen.globalAlpha = 1;
          spots.push({ row, point: [x, y], radius: large });
          if (special) labels.push({ row, x, y });
        }
        if (card) return;
        const taken = [];
        for (const { row, x, y } of labels) {
          dot(x, y, large + 1.5, paint.accent, paint.text);
          const half = wide(row.name, 12, 600) / 2;
          const at = limit(x, half + 4, width - half - 4);
          const spot = [y - large - 11, y + large + 12, y - large - 26, y + large + 27].find((one) => one > 8 && one < height - foot - 6 && !taken.some((box) => Math.abs(box.y - one) < 15 && Math.abs(box.x - at) < box.half + half + 6));
          if (spot === undefined) continue;
          taken.push({ x: at, y: spot, half });
          say(row.name, at, spot, { weight: 600, align: "center" });
        }
        if (me.chart.times.length > 1 && height > 230) bigYear(width - 6, me.near ? 96 : 40);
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
        // The scale upward begins at the foot, and what is in view at the top.
        const tall = scale(lowY, highY, height - foot, card ? 4 : 24, chart.y_log);
        const up = me.near ? nearer(tall, me.near.times, 1 - me.near.y - 1 / me.near.times) : tall;
        const marks = card ? [] : up.marks(Math.max(Math.floor(height / 55), 3));
        const texts = markTexts(marks, chart);
        const side = card ? 4 : Math.max(...marks.map((mark) => wide(texts.get(mark))), 20) + 10;
        const across = closer(scale(lowX, highX, side, width - 10, chart.x_log));
        markArea(side, width - 10, 24, height - foot);
        const theirs = { unit: chart.x_unit, short: chart.x_short_unit };
        const along = card ? [] : across.marks(Math.floor(width / 110));
        if (!card) {
          for (const mark of marks) {
            line(side, up(mark), width - 10, up(mark));
            say(texts.get(mark), side - 8, up(mark), { colour: paint.muted, align: "right" });
          }
          const under = markTexts(along, chart, theirs);
          for (const mark of along) {
            line(across(mark), 24, across(mark), height - foot);
            say(under.get(mark), across(mark), height - foot + 14, { colour: paint.muted, align: "center" });
          }
          say(chart.measure, 0, 9, { colour: paint.muted, most: width * 0.6 });
          say(`${chart.x_measure}${chart.x_log && onlyTens(along) ? ", each step ten times more" : ""}`, width - 10, height - 10, { colour: paint.muted, align: "right", most: width - 20 });
          if (chart.times.length > 1) bigYear(width - 16, height - foot - 14);
        }
        const biggest = data.rows.reduce((most, row) => Math.max(most, row.size), 0);
        const most = Math.min(width, height) * (card ? 0.09 : 0.075);
        spots = [];
        const marked = [];
        const regions = regionsOf();
        const drawRow = (row) => {
          const [value, beside] = [valueAt(row.full, me.at), valueAt(row.fullX, me.at)];
          if (!isNumber(value) || !isNumber(beside)) return;
          const [x, y] = [across(beside), up(value)];
          const seen = !me.near || (x > side - 4 && x < width - 6 && y > 20 && y < height - foot + 4);
          if (!seen && !me.picked.has(row.name)) return;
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
          if (!seen) return;
          spots.push({ row, point: [x, y], radius });
          if (!card && (on || (!me.picked.size && marked.length < (me.near ? 24 : 9)))) marked.push({ row, x, y, radius });
        };
        within(() => data.rows.forEach(drawRow));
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

    // The box round a country's largest piece, and its middle: where its name
    // goes, and what is looked at when it is asked for (France without Guiana).
    function boxOf(rings, place) {
      let best = null;
      for (const ring of rings) {
        let [sum, x, y] = [0, 0, 0];
        ring.forEach(([ax, ay], at) => {
          const [bx, by] = ring[(at + 1) % ring.length];
          const cross = ax * by - bx * ay;
          sum += cross;
          x += (ax + bx) * cross;
          y += (ay + by) * cross;
        });
        if (best && Math.abs(sum) <= best.size) continue;
        const [xs, ys] = [ring.map((point) => point[0]), ring.map((point) => point[1])];
        best = { size: Math.abs(sum), middle: sum ? [x / (3 * sum), y / (3 * sum)] : ring[0], low: [Math.min(...xs), Math.max(...ys)], high: [Math.max(...xs), Math.min(...ys)] };
      }
      const [[left, top], [right, bottom]] = [place(best.low), place(best.high)];
      return { left, top, right, bottom, middle: place(best.middle) };
    }

    // The names of the countries large enough in view to hold them, with what
    // each comes to.
    function nameCountries(values, seen, bottom) {
      const taken = [];
      const boxes = [...paths.boxes].filter(([code]) => values.has(code)).sort(([, a], [, b]) => (b.right - b.left) * (b.bottom - b.top) - (a.right - a.left) * (a.bottom - a.top));
      for (const [code, box] of boxes) {
        const row = values.get(code);
        const [x, y] = seen(box.middle);
        if (x < 0 || x > width || y < 8 || y > bottom - 8) continue;
        const half = wide(row.name, 12, 600) / 2;
        const across = (box.right - box.left) * me.near.times;
        if (half * 2 > across * 1.05 || x - half < 2 || x + half > width - 2) continue;
        const value = valueAt(row.full, me.at);
        const deep = isNumber(value) && (box.bottom - box.top) * me.near.times > 44 ? 14 : 7;
        if (taken.some((one) => Math.abs(one.x - x) < one.half + half + 4 && Math.abs(one.y - y) < one.deep + deep)) continue;
        taken.push({ x, y, half, deep });
        say(row.name, x, deep > 7 ? y - 7 : y, { weight: 600, align: "center" });
        if (deep > 7) say(numberText(value, me.chart), x, y + 8, { align: "center" });
      }
    }

    // Where a line that runs on out of view is named: where it leaves it.
    function endInView(row, last, [from, to], across, up, log) {
      for (let at = Math.min(last, to); at >= from; at = Math.ceil(at) - 1) {
        const value = valueAt(row.full, at);
        if (isNumber(value) && !(log && value <= 0)) return [across(timeAt(at)), up(value)];
      }
      return null;
    }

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
      area = null;
      drawings[me.shape]();
      showNear();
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
      const before = overTime() && me.chart === chart ? me.near : null;
      me.pause();
      settle();
      me.chart = chart;
      place = where;
      me.shape = drawings[shape] ? shape : chart.shapes[0];
      // The years being looked at stay in view from one shape over time to
      // the next; nothing else is in the same place in two.
      me.near = keep && overTime() ? before : null;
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
              if (pen.isPointInPath(spot.path, ((x + dx - spot.aside) / spot.times) * sharp, ((y + dy - spot.down) / spot.times) * sharp)) offer(spot, away);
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
        if (hand.pinched()) {
          pressed = finger = null;
          reading.hidden = true;
          return;
        }
        // Near, a map or a field of bubbles is dragged about; a chart over
        // time is still read, and slid by the strip under it.
        if (pressed && me.near && ZOOMS[me.shape] === "both") {
          if (pressed.last || Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > 9) {
            const from = pressed.last ?? pressed;
            pressed.last = { x: event.clientX, y: event.clientY };
            finger = null;
            reading.hidden = true;
            return pinch({ by: 1, x: 0, y: 0, dx: event.clientX - from.x, dy: event.clientY - from.y });
          }
        }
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
        const tapped = event.type === "pointerup" && pressed && !pressed.last && !hand.pinched() && Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) < 9;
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
      const hand = zoomGestures(canvas, {
        change: pinch,
        nearer: ({ x, y }) => area && about(...shareAt(x, y), ZOOM_STEP),
        slides: () => Boolean(me.near),
      });
      node.zoomer = zoomer();
    }

    // ---- Looking closer ----
    //
    // `me.near` says what is in view; everything that moves it goes through
    // goNear. A shape zooms across, both ways, or not at all.

    // How many times as large the shape in hand can be made.
    function mostTimes() {
      if (!me.chart || size !== "full" || !ZOOMS[me.shape]) return 1;
      if (overTime()) return Math.max((me.chart.times.length - 1 - data.begin) / 3, 1);
      return { map: 14, bubbles: 20, swarm: 30 }[me.shape];
    }
    const canNear = () => mostTimes() > 1.3 && data.singles.length + data.rows.length > 0;
    const shareAt = (x, y) => [limit((x - area.left) / (area.right - area.left), 0, 1), limit((y - area.top) / (area.bottom - area.top), 0, 1)];
    const whole = { times: 1, x: 0, y: 0 };

    function goNear({ times, x, y }) {
      times = limit(times, 1, mostTimes());
      const room = 1 - 1 / times;
      me.near = times < 1.02 ? null : { times, x: limit(x, 0, room), y: ZOOMS[me.shape] === "both" ? limit(y, 0, room) : 0 };
      arrived = 1;
      wake();
    }
    function pinch({ by, x, y, dx, dy }) {
      if (!area || !canNear()) return;
      settle();
      const now = me.near ?? whole;
      const times = limit(now.times * by, 1, mostTimes());
      const [across, down] = shareAt(x, y);
      const kept = 1 / now.times - 1 / times;
      goNear({ times, x: now.x + across * kept - dx / (area.right - area.left) / times, y: now.y + down * kept - dy / (area.bottom - area.top) / times });
    }
    // Go gently to a part of the whole: from the shares x and y, as wide a
    // share as `wide`.
    let stopGliding = null;
    function settle() {
      stopGliding?.();
      stopGliding = null;
    }
    function goGently({ times, x, y }) {
      settle();
      const now = me.near ?? whole;
      times = limit(times, 1, mostTimes());
      const room = 1 - 1 / times;
      const to = { times, x: limit(x, 0, room), y: limit(y, 0, room) };
      stopGliding = glide([1 / now.times, now.x, now.y], [1 / to.times, to.x, to.y], ([wide, x, y]) => goNear({ times: 1 / wide, x, y }));
      return to;
    }
    // Nearer about a point of what is in view, given as shares of it.
    function about(across, down, by) {
      if (!canNear()) return null;
      const now = me.near ?? whole;
      const times = limit(now.times * by, 1, mostTimes());
      const kept = 1 / now.times - 1 / times;
      return goGently({ times, x: now.x + across * kept, y: now.y + down * kept });
    }

    let controls = null;
    function showNear() {
      if (!me.near || !area) return controls?.hide();
      controls ??= zoomControls(node, { onWhole: () => goGently(whole), onSlide: (from) => (settle(), goNear({ ...me.near, x: from })) });
      const across = ZOOMS[me.shape] === "across" ? { left: area.left, top: area.bottom, width: area.right - area.left, from: me.near.x, share: 1 / me.near.times } : {};
      controls.show(across);
    }

    // How Clank reaches it (see zoom.js).
    function zoomer() {
      const plainName = (name) => name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/^the /, "").trim();
      const rowNamed = (name) => data.rows.find((row) => plainName(row.name) === (ALSO_CALLED[plainName(name)] ?? plainName(name)));
      const labelNear = (at) => me.chart.labels[limit(Math.round(at), 0, me.chart.labels.length - 1)];
      const stretchNow = () => {
        const [from, to] = stretch();
        return `${labelNear(Math.ceil(from - 0.02))} to ${labelNear(Math.floor(to + 0.02))}`;
      };
      const kind = () => SHAPES[me.shape].label.toLowerCase();
      const long = (value) => numberText(value, me.chart, { long: true });
      // What is then in view, for him to speak from. The view itself may
      // still be on its way there.
      // `only`, given a row, says whether it is one that was asked about.
      function says(to, only = () => true) {
        const [now, moving] = [me.near, to && to.times > 1.02 ? to : null];
        me.near = moving;
        try {
          const what = `"${me.chart.title}", drawn as ${kind()}`;
          if (overTime()) {
            const seen = stretch();
            const rows = (me.shape === "stream" ? streaming() : me.shape === "stripes" ? spots.map((spot) => spot.row) : chosen()).slice(0, 6).map((row) => {
              const values = valuesIn(row, seen);
              return values.length ? `${row.name} from ${long(values[0])} to ${long(values.at(-1))}` : `${row.name}: no numbers`;
            });
            return `${what}, now shows ${stretchNow()}${moving ? "" : ", all it covers"}. In view: ${rows.join("; ")}.`;
          }
          const inside = data.singles
            .map((row) => ({ row, value: valueAt(row.full, me.at), at: centreOf(row) }))
            .filter(({ row, value, at }) => isNumber(value) && at && only(row) && (!moving || (at[0] >= moving.x && at[0] <= moving.x + 1 / moving.times && (ZOOMS[me.shape] !== "both" || (at[1] >= moving.y && at[1] <= moving.y + 1 / moving.times)))))
            .sort((a, b) => b.value - a.value);
          const listed = inside.length > 12 ? [...inside.slice(0, 6), ...inside.slice(-4)] : inside;
          return `${what}, is ${moving ? "nearer" : "whole again"}, in ${labelAt(me.at)}. In view, highest first${inside.length > 12 ? ` (the top six and last four of ${inside.length})` : ""}: ${listed.map(({ row, value }) => `${row.name} ${long(value)}`).join("; ") || "nothing with a number"}.`;
        } finally {
          me.near = now;
        }
      }
      // Where a row is in the whole picture, as shares of it.
      function centreOf(row) {
        if (!ZOOMS[me.shape]) return [0, 0];
        if (me.shape === "map") {
          const box = paths?.boxes.get(row.code);
          return box ? shareAt(...box.middle) : null;
        }
        const value = valueAt(row.full, me.at);
        const spot = (value, values, log) => {
          let [low, high] = [Math.min(...values), Math.max(...values)];
          [low, high] = log ? [low / 1.15, high * 1.15] : [low - (high - low) * 0.05, high + (high - low) * 0.05];
          return scale(low, high, 0, 1, log)(value);
        };
        if (me.shape === "swarm") return isNumber(value) ? [scale(data.steep ? data.least : data.low, data.high, 0, 1, data.steep)(value), 0] : null;
        const beside = row.fullX ? valueAt(row.fullX, me.at) : null;
        if (!isNumber(value) || !isNumber(beside)) return null;
        const every = (key) => data.rows.flatMap((one) => one[key].filter(isNumber));
        return [spot(beside, every("fullX"), me.chart.x_log), 1 - spot(value, every("full"), me.chart.y_log)];
      }
      function toBox({ left, top, right, bottom }, most) {
        const [wide, tall] = [(right - left) / width, (bottom - top) / area.bottom];
        const times = limit(0.86 / Math.max(wide, tall), 1, most);
        return goGently({ times, x: (left + right) / 2 / width - 0.5 / times, y: (top + bottom) / 2 / area.bottom - 0.5 / times });
      }
      async function toPlace(name) {
        const region = PARTS_OF_THE_WORLD[plainName(name)];
        const row = rowNamed(name);
        if (!region && !row) throw new Error(`There is no "${name}" on this graph.`);
        // A place is looked at on the map where there is one: a part of the
        // world always, a country from a race, which has nothing nearer. A
        // line already drawn for it is picked out where it is.
        const hasMap = me.chart.shapes.includes("map") && Boolean(turnTo);
        if (me.shape !== "map" && hasMap && (region ? !(row && overTime()) : !ZOOMS[me.shape])) {
          await turnTo("map");
          draw();
        }
        if (region && !row && me.shape !== "map") throw new Error("Only a map can be taken to a part of the world, and this graph has none.");
        if (me.shape === "map") {
          if (!paths) draw();
          if (region) {
            // The sides of a region bulge on a round world: its corners and the
            // middles of its edges, all inside.
            const [west, south, east, north] = region;
            const points = [west, (west + east) / 2, east].flatMap((lon) => [south, (south + north) / 2, north].map((lat) => paths.place(onEarth(lon, lat))));
            const inRegion = (code) => {
              const box = paths.boxes.get(code);
              if (!box) return false;
              const [x, y] = box.middle;
              // How far west and east the region reaches at that height.
              const lat = [...Array(41).keys()].map((step) => mix(south, north, step / 40)).find((one) => paths.place(onEarth(0, one))[1] <= y);
              return y <= paths.place(onEarth(0, south))[1] && lat !== undefined && x >= paths.place(onEarth(west, lat))[0] && x <= paths.place(onEarth(east, lat))[0];
            };
            const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)];
            return says(toBox({ left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }, 14), (one) => inRegion(one.code));
          }
          const box = paths.boxes.get(row.code);
          if (!box) throw new Error(`${row.name} is not drawn on the map: it is too small.`);
          if (!me.picked.has(row.name)) me.pick(row.name);
          return says(toBox(box, 8));
        }
        if (!me.picked.has(row.name)) me.pick(row.name);
        const at = centreOf(row);
        if (overTime() || !ZOOMS[me.shape] || !at) return `${row.name} is picked out. ${says(me.near)}`;
        const times = me.shape === "swarm" ? 6 : 4;
        return says(goGently({ times, x: at[0] - 0.5 / times, y: at[1] - 0.5 / times }));
      }
      async function toYears(start, end) {
        const year = (text, ends) => {
          const said = String(text ?? "").trim();
          if (/^-?\d{1,6}$/.test(said)) return Number(said) + (ends ? 0.999 : 0);
          const moment = zoomMoment(said, ends);
          if (moment === null) return null;
          const day = new Date(moment * 1000);
          const first = new Date(day.getFullYear(), 0, 1);
          return day.getFullYear() + (day - first) / (365.25 * 86400000);
        };
        const [first, last] = [me.chart.times[data.begin], me.chart.times.at(-1)];
        const [from, to] = [year(start, false), year(end || start, true)];
        if (from === null && to === null) throw new Error("Say which years, as numbers.");
        if ((from ?? first) > last || (to ?? last) < first) throw new Error(`This graph only covers ${labelNear(data.begin)} to ${labelNear(me.chart.times.length - 1)}.`);
        if (!overTime()) {
          const one = !end || String(start) === String(end) || !start;
          if (one || !me.chart.shapes.includes("lines") || !turnTo) {
            me.seek(limit(Math.floor(placeOf(to ?? from)), 0, me.chart.times.length - 1));
            return says(me.near);
          }
          await turnTo("lines");
        }
        if (!canNear()) throw new Error("There are too few years on this graph to look closer at.");
        const long = last - first;
        // To the last number of the stretch and no further.
        const ends = Math.min(Math.floor(placeOf(Math.min(to ?? last, last)) + 1e-9), me.chart.times.length - 1);
        const [a, b] = [Math.max(from ?? first, first), Math.max(me.chart.times[ends], (from ?? first) + long / mostTimes())];
        const wide = Math.max((b - a) / long, 1 / mostTimes());
        return says(goGently({ times: 1 / wide, x: (a - first) / long, y: 0 }));
      }
      return {
        name: () => me.chart?.title ?? "",
        can: () => Boolean(me.chart && data && (area || !ZOOMS[me.shape])),
        state: () => ({
          covers: `${labelNear(data.begin)} to ${labelNear(me.chart.times.length - 1)}, drawn as ${kind()}`,
          ...(me.near ? { shows: overTime() ? stretchNow() : `${me.near.times.toFixed(1)} times nearer` } : {}),
        }),
        async act({ move, start, end, place: where }) {
          // One playing through its years comes to rest, so that what is said
          // of it is what stays on screen.
          if (me.playing) me.seek(restsAt());
          if (move === "to") return where ? toPlace(where) : toYears(start, end);
          if (!ZOOMS[me.shape] && (move === "out" || move === "whole")) throw new Error("All of it is showing already.");
          if (!ZOOMS[me.shape] && move === "in" && me.chart.shapes.includes("lines") && turnTo) {
            // A race has nothing nearer to show; its latest years as lines do.
            await turnTo("lines");
            draw();
            if (canNear()) return says(about(1, 0.5, ZOOM_STEP));
          }
          if (!canNear()) throw new Error(ZOOMS[me.shape] ? "There is too little on this graph to look closer at." : `A ${kind()} is not zoomed: ask for a stretch of years, or for one of its other shapes: ${me.chart.shapes.filter((shape) => ZOOMS[shape]).map((shape) => SHAPES[shape].label).join(", ")}.`);
          const now = me.near ?? whole;
          if (move === "whole") return says(goGently(whole));
          if (move === "in") {
            if (now.times > mostTimes() * 0.98) throw new Error("That is as close as this graph goes.");
            return says(about(0.5, 0.5, ZOOM_STEP));
          }
          if (!me.near) throw new Error("All of it is showing already.");
          if (move === "out") return says(about(0.5, 0.5, 1 / ZOOM_STEP));
          const by = (move === "earlier" ? -0.7 : 0.7) / now.times;
          return says(goGently({ ...now, x: now.x + by }));
        },
      };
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
      turnTo: (shape) => showShape(shape),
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
      if (!picture.picked.size && chart.mode !== "parts" && chart.rows.length > 1) parts.push(element("span", "graph-hint", `Tap one to ${chart.mode === "bubbles" ? "see where it has been" : "follow it"}${ZOOMS[picture.shape] ? ", or pinch to look closer" : ""}`));
      pickedRow.replaceChildren(...parts);
    }

    function showShape(shape, keep = true) {
      const drawn = picture.show(chart, shape, { where: place, keep }).catch((error) => toast(error.message));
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
      return drawn;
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
      if (picture.canPlay() && !["lines", "stream", "stripes"].includes(picture.shape)) setTimeout(() => cards[at] === card && !picture.picked.size && !picture.near && picture.play(), 900);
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
    .graph-sheet-picture.near { text-align: left; }
    .graph-sheet-picture.near img { max-width: none; max-height: none; cursor: zoom-out; }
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
      frame.append(image);
      pictureZoom(frame, image, thing.title);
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

  // A picture looked at closer: by two fingers, by a tap, which goes nearer to
  // where it landed and back again, or by asking. Near, it is dragged about as
  // anything that scrolls is.
  function pictureZoom(frame, image, title) {
    let times = 1;
    // [width, height] of the picture when all of it shows.
    let size = null;
    const to = (wanted, x = frame.clientWidth / 2, y = frame.clientHeight / 2) => {
      const box = image.getBoundingClientRect();
      const outer = frame.getBoundingClientRect();
      if (times === 1) size = [box.width, box.height];
      if (!size?.[0]) return;
      const [across, down] = [between((x + outer.left - box.left) / box.width, 0, 1), between((y + outer.top - box.top) / box.height, 0, 1)];
      times = between(wanted, 1, 6);
      if (times < 1.03) times = 1;
      // The frame keeps its height, so that nothing under it moves.
      frame.style.height = times > 1 ? `${outer.height}px` : "";
      frame.classList.toggle("near", times > 1);
      image.style.width = times > 1 ? `${size[0] * times}px` : "";
      if (times === 1) return;
      const now = image.getBoundingClientRect();
      frame.scrollLeft += now.left + across * now.width - (outer.left + x);
      frame.scrollTop += now.top + down * now.height - (outer.top + y);
    };
    const hand = zoomGestures(frame, {
      change: ({ by, x, y, dx, dy }) => {
        to(times * by, x, y);
        frame.scrollLeft -= dx;
        frame.scrollTop -= dy;
      },
      nearer: () => {},
    });
    image.addEventListener("click", (event) => {
      if (hand.pinched()) return;
      const box = frame.getBoundingClientRect();
      to(times > 1 ? 1 : ZOOM_STEP, event.clientX - box.left, event.clientY - box.top);
    });
    frame.zoomer = {
      name: () => title,
      can: () => image.complete && image.naturalWidth > 0,
      state: () => ({ covers: "a picture", ...(times > 1 ? { shows: `${times.toFixed(1)} times nearer` } : {}) }),
      act({ move }) {
        if (move === "to" || move === "earlier" || move === "later") throw new Error("This one is a picture: it can only be made larger or smaller, and dragged about.");
        if (move === "in" && times > 5.8) throw new Error("That is as close as the picture goes.");
        if (move === "out" && times === 1) throw new Error("All of it is showing already.");
        to(move === "whole" ? 1 : times * (move === "in" ? ZOOM_STEP : 1 / ZOOM_STEP));
        return `The picture "${title}" is ${times === 1 ? "whole again" : `${times.toFixed(1)} times as large`}.`;
      },
    };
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
