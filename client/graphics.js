"use strict";
// The kit's pictures: gauges, rings, ranked bars, parts of a whole, columns, a
// calendar of days, timelines, photographs with words on them, cards and
// tags. What makes a dashboard something to look at and not a page of words.
//
// Loaded by board.html after kit.js; a free-form page may load it too, with
// /client/graphics.css. Every one is a plain function that returns a node,
// remembers nothing, and fits the box it is put in. Colours are palette names
// ("green") or roles ("accent"), so each look dresses them. The table under
// "Graphics" in docs/dashboard-design.md says which to use for what.

const COLOUR_NAME = /^[a-z][a-z0-9-]*$/;
// What takes turns when each thing in a set needs a colour of its own:
// neighbours are far apart on the wheel, so they are told apart at a glance.
const TURNS = ["blue", "peach", "green", "pink", "yellow", "teal", "mauve", "red", "sky", "lavender"];

function ink(name, fallback = "accent") {
  return `var(--${COLOUR_NAME.test(name ?? "") ? name : fallback})`;
}

function turn(index) {
  return TURNS[((index % TURNS.length) + TURNS.length) % TURNS.length];
}

function drawn(tag, attributes = {}) {
  const node = document.createElementNS(SVG_SPACE, tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

const between = (value, low, high) => Math.min(Math.max(value, low), high);

// A part of a circle as a path. Angles are in degrees, clockwise from the top.
function arc(radius, from, to) {
  const at = (angle) => [50 + radius * Math.sin((angle * Math.PI) / 180), 50 - radius * Math.cos((angle * Math.PI) / 180)].map((part) => part.toFixed(2)).join(" ");
  return `M${at(from)} A${radius} ${radius} 0 ${to - from > 180 ? 1 : 0} 1 ${at(to)}`;
}

// What stands in the middle of a dial or a ring: a figure over a few words.
function middle(figure, label, name) {
  const words = element("div", "g-middle");
  if (name) words.append(icon(name, "g-middle-icon"));
  if (figure !== undefined && figure !== null && figure !== "") {
    const shown = element("div", "g-dial-figure");
    shown.append(figure);
    words.append(shown);
  }
  if (label) words.append(element("div", "g-middle-label", label));
  return words;
}

// A dial open at the bottom, for a number that has a lowest and a highest: a
// speed, a level, an index. `bands` colours it by where the value falls:
// [[50, "green"], [100, "yellow"], [500, "red"]], each up to its number.
function gauge(value, { min = 0, max = 100, figure, label, colour = "accent", bands } = {}) {
  const node = element("div", "g-dial g-gauge");
  const svg = drawn("svg", { viewBox: "0 0 100 86" });
  const [from, to] = [-125, 125];
  const angle = (amount) => from + between((amount - min) / (max - min || 1), 0, 1) * (to - from);
  svg.append(drawn("path", { d: arc(42, from, to), class: "g-track" }));
  let shade = colour;
  if (bands?.length) {
    shade = (bands.find(([top]) => value <= top) ?? bands.at(-1))[1];
    // The bands themselves, as a thin line inside the dial.
    let start = min;
    for (const [top, name] of bands) {
      const end = Math.min(top, max);
      if (end > start) svg.append(drawn("path", { d: arc(34.5, angle(start) + 1, angle(end) - 1), class: "g-band", style: `stroke: ${ink(name)}` }));
      start = Math.max(start, end);
    }
  }
  if (Number.isFinite(value)) {
    const reach = angle(value);
    if (reach > from + 0.5) svg.append(drawn("path", { d: arc(42, from, reach), class: "g-fill", style: `stroke: ${ink(shade)}` }));
  }
  node.append(svg, middle(figure ?? String(value ?? ""), label));
  node.style.setProperty("--g-ink", ink(shade));
  return node;
}

// A whole ring, for a share of something: how far through, how full. `share`
// is 0 to 1.
function ring(share, { figure, label, colour = "accent", icon: name } = {}) {
  const node = element("div", "g-dial g-ring");
  const svg = drawn("svg", { viewBox: "0 0 100 100" });
  svg.append(drawn("circle", { cx: 50, cy: 50, r: 43, class: "g-track" }));
  const part = between(Number(share) || 0, 0, 1);
  if (part >= 0.999) svg.append(drawn("circle", { cx: 50, cy: 50, r: 43, class: "g-fill", style: `stroke: ${ink(colour)}` }));
  else if (part > 0.004) svg.append(drawn("path", { d: arc(43, 0, part * 360), class: "g-fill", style: `stroke: ${ink(colour)}` }));
  node.append(svg, middle(figure ?? `${Math.round(part * 100)}%`, label, name));
  node.style.setProperty("--g-ink", ink(colour));
  return node;
}

// Parts of a whole: a ring in as many colours as there are parts, and what
// each is. `parts` is [{ label, value, text, colour, onTap }].
function partsRing(parts, { figure, label } = {}) {
  const known = parts.filter((part) => part.value > 0);
  const total = known.reduce((sum, part) => sum + part.value, 0) || 1;
  const node = element("div", "g-parts");
  const dial = element("div", "g-dial g-ring");
  const svg = drawn("svg", { viewBox: "0 0 100 100" });
  const legend = element("div", "g-legend");
  let at = 0;
  known.forEach((part, index) => {
    const colour = ink(part.colour ?? turn(index));
    const wide = (part.value / total) * 360;
    const gap = known.length > 1 ? Math.min(1.6, wide / 4) : 0;
    if (known.length === 1) svg.append(drawn("circle", { cx: 50, cy: 50, r: 41, class: "g-part", style: `stroke: ${colour}` }));
    else svg.append(drawn("path", { d: arc(41, at + gap, at + wide - gap), class: "g-part", style: `stroke: ${colour}` }));
    at += wide;
    const row = element(part.onTap ? "button" : "div", "g-key");
    if (part.onTap) {
      row.type = "button";
      row.addEventListener("click", part.onTap);
    }
    const mark = drawn("svg", { viewBox: "0 0 10 10", class: "g-key-mark" });
    mark.append(drawn("circle", { cx: 5, cy: 5, r: 5, style: `fill: ${colour}` }));
    row.append(mark, element("span", "g-key-label", part.label), element("strong", "g-key-value", part.text ?? `${Math.round((part.value / total) * 100)}%`));
    legend.append(row);
  });
  dial.append(svg, middle(figure ?? "", label));
  node.append(dial, legend);
  return node;
}

// Things in order of size, each with its name, a bar and its number. `rows`
// is [{ label, value, text, note, colour, icon, picture, onTap }]; a bar's
// length is measured against `max`, or the largest here.
function rankBars(rows, { max, colour = "accent" } = {}) {
  const top = max ?? Math.max(...rows.map((row) => Math.abs(row.value) || 0), 0);
  const list = element("div", "g-bars");
  for (const row of rows) {
    const line = element(row.onTap ? "button" : "div", "g-bar");
    if (row.onTap) {
      line.type = "button";
      line.addEventListener("click", row.onTap);
    }
    const shade = ink(row.colour ?? colour);
    if (row.picture) line.append(photo(row.picture, { width: 120, className: "g-bar-picture", icon: row.icon }));
    else if (row.icon) line.append(badge(row.icon, row.colour ?? colour));
    const middlePart = element("div", "g-bar-middle");
    const words = element("div", "g-bar-words");
    words.append(element("span", "g-bar-label", row.label));
    if (row.note) words.append(element("span", "g-bar-note", row.note));
    words.append(element("strong", "g-bar-value", row.text ?? String(row.value ?? "")));
    const track = element("div", "g-bar-track");
    const fill = element("div", "g-bar-fill");
    fill.style.width = `${top > 0 ? between((Math.abs(row.value) || 0) / top, 0, 1) * 100 : 0}%`;
    fill.style.background = shade;
    track.append(fill);
    middlePart.append(words, track);
    line.append(middlePart);
    list.append(line);
  }
  return list;
}

// A column for each of a few things that are not moments in time (planets,
// teams, days of the week). For values over time use chart(), which a finger
// can read. The same rows as rankBars().
function columns(rows, { max, colour = "accent" } = {}) {
  const top = max ?? Math.max(...rows.map((row) => Number(row.value) || 0), 0);
  const node = element("div", "g-columns");
  for (const row of rows) {
    const column = element(row.onTap ? "button" : "div", "g-column");
    if (row.onTap) {
      column.type = "button";
      column.addEventListener("click", row.onTap);
    }
    const space = element("div", "g-column-space");
    const fill = element("div", "g-column-fill");
    fill.style.height = `calc((100% - 1.5rem) * ${top > 0 ? between((Number(row.value) || 0) / top, 0, 1) : 0})`;
    fill.style.background = ink(row.colour ?? colour);
    space.append(element("strong", "g-column-value", row.text ?? String(row.value ?? "")), fill);
    column.append(space, element("span", "g-column-label", row.label));
    node.append(column);
  }
  return node;
}

// A square for each day, weeks side by side, the fuller the colour the more
// there was. `days` is [{ date: "2026-12-22", value, onTap }].
function dayGrid(days, { max, colour = "accent" } = {}) {
  const known = days.filter((day) => day.date).sort((one, other) => (one.date < other.date ? -1 : 1));
  const top = max ?? Math.max(...known.map((day) => day.value || 0), 0);
  const node = element("div", "g-days");
  if (!known.length) return node;
  const first = new Date(`${known[0].date.slice(0, 10)}T12:00`).getDay();
  for (let blank = 0; blank < first; blank += 1) node.append(element("span", "g-day blank"));
  for (const day of known) {
    const square = element(day.onTap ? "button" : "span", "g-day");
    if (day.onTap) {
      square.type = "button";
      square.setAttribute("aria-label", day.date);
      square.addEventListener("click", day.onTap);
    }
    const share = top > 0 ? between((day.value || 0) / top, 0, 1) : 0;
    if (share > 0) square.style.background = `color-mix(in srgb, ${ink(colour)} ${Math.round(25 + share * 75)}%, var(--inset))`;
    node.append(square);
  }
  return node;
}

// Things in the order they happen, down a line. `items` is [{ when, title,
// text, icon, colour, state, onTap }]; state "done" is dimmed, "next" is
// marked out.
function timeline(items) {
  const node = element("div", "g-timeline");
  for (const item of items) {
    const row = element(item.onTap ? "button" : "div", `g-moment ${item.state ?? ""}`.trim());
    if (item.onTap) {
      row.type = "button";
      row.addEventListener("click", item.onTap);
    }
    row.style.setProperty("--g-ink", ink(item.colour));
    const words = element("div", "g-moment-words");
    if (item.when) words.append(element("div", "g-moment-when", item.when));
    words.append(element("div", "g-moment-title", item.title));
    if (item.text) words.append(element("div", "g-moment-text", item.text));
    const mark = element("div", "g-moment-mark");
    if (item.icon) mark.append(icon(item.icon));
    else {
      const dot = drawn("svg", { viewBox: "0 0 10 10", class: "g-moment-dot" });
      dot.append(drawn("circle", { cx: 5, cy: 5, r: 4 }));
      mark.append(dot);
    }
    row.append(mark, words);
    node.append(row);
  }
  return node;
}

// A photograph filling its box, with words over the foot of it. Until it has
// come, and if it never does, the box holds a wash of colour and an icon, so
// there is never a hole. `width` is how wide it will be shown at most.
function photo(url, { title, text, tag: label, width = 900, icon: name = "image", colour = "accent", className = "", onTap } = {}) {
  const node = element(onTap ? "button" : "div", `g-photo ${className}`.trim());
  if (onTap) {
    node.type = "button";
    node.addEventListener("click", onTap);
  }
  node.style.setProperty("--g-ink", ink(colour));
  node.append(icon(name, "g-photo-icon"));
  if (typeof url === "string" && /^https:\/\//.test(url)) node.append(smallPicture(url, width, "g-photo-picture"));
  if (label) node.append(element("span", "g-photo-tag", label));
  if (title || text) {
    const words = element("div", "g-photo-words");
    if (title) words.append(element("div", "g-photo-title", title));
    if (text) words.append(element("div", "g-photo-text", text));
    node.append(words);
  }
  return node;
}

// Cards side by side, as many across as fit: [{ picture, title, text, tag,
// icon, colour, onTap }].
function cards(items) {
  const node = element("div", "g-cards");
  items.forEach((item, index) => {
    const card = element(item.onTap ? "button" : "div", "g-card");
    if (item.onTap) {
      card.type = "button";
      card.addEventListener("click", item.onTap);
    }
    card.append(photo(item.picture, { width: 420, icon: item.icon ?? "image", colour: item.colour ?? turn(index), tag: item.tag }));
    const words = element("div", "g-card-words");
    words.append(element("div", "g-card-title", item.title));
    if (item.text) words.append(element("div", "g-card-text", item.text));
    card.append(words);
    node.append(card);
  });
  return node;
}

// A word or two in a coloured pill: a state, a kind, "New".
function tag(text, colour = "accent", name = "") {
  const node = element("span", "g-tag");
  node.style.setProperty("--g-ink", ink(colour));
  if (name) node.append(icon(name));
  node.append(text);
  return node;
}

// An icon on a patch of its own colour: the mark at the head of a row.
function badge(name, colour = "accent") {
  const node = element("span", "g-badge");
  node.style.setProperty("--g-ink", ink(colour));
  node.append(icon(name));
  return node;
}

// A burst of coloured scraps over a node, once, for something worth cheering:
// a win, a launch, the last thing on a list. Never on a timer or a refresh.
const SCRAPS = 26;
function celebrate(node) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches || snapshotMs) return;
  const burst = element("div", "g-burst");
  for (let index = 0; index < SCRAPS; index += 1) {
    const scrap = element("i");
    const angle = Math.random() * 2 * Math.PI;
    const far = 25 + Math.random() * 45;
    scrap.style.background = ink(turn(index));
    scrap.style.setProperty("--g-x", `${(Math.cos(angle) * far).toFixed(1)}cqmin`);
    scrap.style.setProperty("--g-y", `${(Math.sin(angle) * far).toFixed(1)}cqmin`);
    scrap.style.setProperty("--g-turn", `${Math.round(Math.random() * 720)}deg`);
    burst.append(scrap);
  }
  node.append(burst);
  setTimeout(() => burst.remove(), 1600);
}
