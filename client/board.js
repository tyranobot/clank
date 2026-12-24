// Widget board: renders a layout file (dashboards/<name>.json) as a grid of
// widgets and lets it be rearranged, resized and configured on screen.
//
// A layout looks like:
//   { "title": "Home", "widgets": [
//       { "id": "a1", "type": "clock", "x": 0, "y": 0, "w": 6, "h": 4, "settings": {} } ] }
// x/y/w/h are cells on a 12 x 8 grid. Widget types live in client/widgets/*.js
// and add themselves with registerWidget(); see the comment above it.

const COLUMNS = 12;
const ROWS = 8;
const SAVE_DELAY_MS = 300;
const TOAST_MS = 6000;
const HOLD_TO_EDIT_MS = 2000;
const HOLD_SLOP_PX = 12;
// How often a dashboard checks whether what it shows has changed, and how much
// of each widget's text it reports.
const SCREEN_REPORT_MS = 3000;
const FIRST_REPORT_MS = 1200;
const SCREEN_REPORT_TEXT = 600;
// How soon after a tap, so that Clank knows where the person has gone.
const TAP_REPORT_MS = 500;
// How many rows a list widget may show once it fills the screen.
const MAXIMIZED_COUNT = 50;
// Things inside a widget that respond to a tap themselves, even when the widget is small.
const DIRECT_CONTROLS = "input, textarea, select, a, .button, .icon-button, [data-direct]";
const MAX_PORTRAIT_ROWS = 12;
// Accent colours a widget can be given in its settings: names from the palette.
const ACCENTS = [
  "rosewater", "flamingo", "pink", "mauve", "red", "maroon", "peach",
  "yellow", "green", "teal", "sky", "sapphire", "blue", "lavender",
];
// How a widget's tile can be dressed (graphics.css), whatever its type.
const DRESSES = [
  ["", "The usual tile"],
  ["wash", "A wash of its color"],
  ["solid", "Filled with its color"],
  ["edge", "Picture to the edges"],
  ["bare", "No tile"],
];
const FLAVORS = [
  ["mocha", "Mocha (darkest)"],
  ["macchiato", "Macchiato"],
  ["frappe", "Frappé"],
  ["latte", "Latte (light)"],
];

// Which version of the dashboards' files this page was built from (the server
// puts it on this script's address), so the server can tell Clank whether a
// display has taken his latest change.
const codeVersion = new URL(document.currentScript.src).searchParams.get("c") ?? "";
// When this page last took a layout from the server.
let layoutTakenAt = 0;

const byId = (id) => document.getElementById(id);
const boardName = new URLSearchParams(location.search).get("name");
const boardUrl = `/api/dashboards/${encodeURIComponent(boardName)}`;
const grid = byId("grid");
const widgetTypes = new Map();
const instances = new Map(); // widget id -> { widget, node, body, title, intervals, tasks, signature }
let layout = { title: "", widgets: [] };
let editing = false;
// The widget currently filling the screen, if any.
let maximizedId = null;
let gestureActive = false;
let saveTimer = null;
let toastTimer = null;
let sourcesPromise = null;

// ---- Tabs, values and what is picked ----
//
// A layout may split its widgets over tabs: `tabs` lists their titles and
// each widget names its own with `tab` (none means the first). A tab may be
// { title, when } to open by itself when something is so (see followMoment).
//
// A layout may also carry `values`, such as { "team": "PIT" }. "{team}" in any
// widget's settings is filled with it, so one layout serves any team, and a
// widget reads it with picked("team"). pick() changes what is picked while the
// dashboard is open, for every widget that reads it; nothing is saved.
let currentTab = 0;
// When a person last chose a tab by hand, which the moment does not overrule
// for a while.
let tabChosenAt = 0;
const HAND_PICK_HOLDS_MS = 10 * 60000;
const FOLLOW_EVERY_MS = 60000;
const MAX_PICK_LENGTH = 200;
const PLACEHOLDER = /\{([a-z][a-z0-9_]*)\}/g;
const picks = new Map(); // topic -> what is picked, over the layout's own value

function tabList() {
  const tabs = Array.isArray(layout.tabs) ? layout.tabs : [];
  return tabs.map((tab) => (typeof tab === "string" ? { title: tab } : tab)).filter((tab) => tab?.title);
}

function tabOf(widget) {
  return Math.max(tabList().findIndex((tab) => tab.title === widget.tab), 0);
}

// The widgets of the tab in view: all of them where there are no tabs.
function shownWidgets() {
  return tabList().length > 1 ? layout.widgets.filter((widget) => tabOf(widget) === currentTab) : layout.widgets;
}

function valueOf(topic) {
  return picks.has(topic) ? picks.get(topic) : layout.values?.[topic] ?? null;
}

// Fill "{name}" in text with the layout's value of that name. Only names the
// layout declares are filled, so braces that mean something else are left be.
function fillValues(text, instance) {
  if (typeof text !== "string" || !layout.values) return text;
  return text.replace(PLACEHOLDER, (whole, name) => {
    if (!(name in layout.values)) return whole;
    instance?.fills.add(name);
    return String(valueOf(name) ?? "");
  });
}

function setPick(topic, value) {
  const next = value === null || value === undefined ? null : String(value).slice(0, MAX_PICK_LENGTH);
  if (next === null) picks.delete(topic);
  else picks.set(topic, next);
  for (const instance of [...instances.values()]) {
    // A widget whose settings were filled with it starts again; one that
    // only reads it is drawn again.
    if (instance.fills.has(topic)) remount(instance.widget);
    else if (instance.topics.has(topic)) instance.tasks.forEach((entry) => entry.run());
  }
}

// Swipe to another dashboard, or arrive at this one, with a widget filling
// the screen, a tab open or things picked.
function goTo(name, options = {}) {
  const message = { type: "show", name, widget: options.widget, tab: options.tab, values: options.values };
  if (!name || name === boardName) return arrive(message);
  if (window.parent === window) return toast("Other dashboards are only there on the display itself.");
  window.parent.postMessage(message, location.origin);
}

function arrive({ widget, tab, values }) {
  if (values && typeof values === "object") {
    for (const [topic, value] of Object.entries(values)) if (valueOf(topic) !== String(value)) setPick(topic, value);
  }
  if (tab !== undefined && tab !== null) showTab(tab, true);
  if (typeof widget === "string" && !editing && maximizedId !== widget) {
    if (maximizedId !== null) restoreWidget();
    maximizeWidget(widget);
  }
}

function showTab(which, byPerson = false) {
  const tabs = tabList();
  const at = typeof which === "number" ? which : tabs.findIndex((tab) => tab.title === which);
  if (at < 0 || at >= tabs.length) return;
  if (byPerson) tabChosenAt = Date.now();
  if (at === currentTab) return;
  maximizedId = null;
  currentTab = at;
  applyLayout(layout);
}

function drawTabs() {
  const tabs = tabList();
  const shown = tabs.length > 1;
  byId("tabs").hidden = !shown;
  document.body.classList.toggle("tabbed", shown);
  currentTab = shown ? Math.min(currentTab, tabs.length - 1) : 0;
  // A layout may ask for its tabs down the side, each with an icon over its
  // title, in the manner of a wall calendar's navigation bar.
  const side = shown && layout.tabsAt === "side";
  document.body.classList.toggle("tabs-side", side);
  if (!shown) return;
  if (!side) return byId("tabs").replaceChildren(choice(tabs.map((tab, at) => [at, tab.title]), currentTab, (at) => showTab(at, true)));
  byId("tabs").replaceChildren(
    ...tabs.map((tab, at) => {
      const button = actionButton("", () => showTab(at, true), "side-tab");
      button.setAttribute("aria-pressed", String(at === currentTab));
      button.append(icon(typeof tab.icon === "string" ? tab.icon : "circle"), element("span", "", tab.title));
      return button;
    })
  );
}

// Whether a tab's `when` is so: { source, path, is | above | below }. `path`
// is a dotted way into the source's data ("events.0.status.type.state"). With
// none of is, above or below, it is so when there is anything there at all.
function holds(when, data) {
  let value = data;
  for (const key of String(when.path ?? "").split(".").filter(Boolean)) value = value?.[key];
  if ("is" in when) return String(value) === String(when.is);
  if ("above" in when) return Number(value) > when.above;
  if ("below" in when) return Number(value) < when.below;
  return value !== undefined && value !== null && value !== false && value !== "" && !(Array.isArray(value) && !value.length);
}

// Open the first tab whose `when` is so (game day, a storm warning), and go
// back to the first tab with no `when` once none is. It acts only when the
// answer changes, and never within a while of a person choosing a tab.
let momentTab = null;

async function followMoment() {
  const tabs = tabList();
  if (editing || !tabs.some((tab) => tab.when?.source)) return;
  let chosen = Math.max(tabs.findIndex((tab) => !tab.when), 0);
  for (const [at, tab] of tabs.entries()) {
    if (!tab.when?.source) continue;
    const entry = await heldSource(tab.when.source, tab.when.values).catch(() => null);
    if (entry && holds(tab.when, entry.data)) {
      chosen = at;
      break;
    }
  }
  if (chosen === momentTab) return;
  momentTab = chosen;
  if (Date.now() - tabChosenAt >= HAND_PICK_HOLDS_MS) showTab(chosen);
}

setInterval(() => isOnScreen() && followMoment(), FOLLOW_EVERY_MS);

// Add a widget type. `definition` has:
//   name, description         shown in the "Add widget" picker
//   accent                    optional colour for the widget's highlights
//   dress                     optional: how its tile is dressed unless its
//                             settings say otherwise (see DRESSES)
//   title                     default heading ("" for none)
//   size                      default [columns, rows]
//   settings                  list of { key, label, type, default, ... } fields the
//                             settings sheet builds a form from. Types: text,
//                             textarea, number, toggle, select (options), datetime,
//                             source (kind), sources (kind, pick several) and
//                             hidden (state the widget keeps; no form field).
//                             A hidden field, and any field with
//                             personal: true (what a person puts in that is
//                             theirs: a team, a league), is saved in the
//                             dashboard's companion file, <name>.local.json,
//                             which git does not track, and not in the layout.
//   styles                    optional CSS text for the widget
//   render(context)           draws into context.body. The context also offers:
//       settings              current settings with defaults filled in
//       maximized             true while the widget fills the screen
//       load(source, values)  latest data for a source, at once if the board
//                             already holds it; use this rather than loadSource,
//                             so the widget shows when it was refreshed and is
//                             redrawn the moment the source has new data
//       refresh(seconds, fn)  run fn now and on a timer, paused while off screen
//       every(ms, fn)         run fn now and on a timer that never pauses
//       save(patch)           persist changes to this widget's settings
//       detail(title, build, options)   open a page of detail over the widget
//                             while it fills the screen, with a Back button:
//                             what a tap on a row, a game or a day leads to.
//                             build(content, close) fills it and may be async
//                             and may open a further page. With { live: true }
//                             build runs again each time the widget redraws,
//                             so read the data inside build with load()
//       expand(title, build)  the same as detail(); kept for older widgets
//       ask(text)             hand Clank a request, as if it had been typed:
//                             for a button that needs him ("Put this game on")
//       open(url)             open a web link outside the display
//       picked(topic)         what is picked on this dashboard under a name of
//                             your choosing ("boat", "team"), or null. Read it
//                             inside refresh(): the widget is drawn again
//                             whenever it changes
//       pick(topic, value)    pick something for every widget here that reads
//                             that topic (the map marks it, the list scrolls to
//                             it); null puts it back
//       go(dashboard, { widget, tab, values })   swipe to another dashboard
//                             (null for this one), optionally with one widget
//                             filling the screen, a tab open, and things
//                             picked there
//       here(type)            the id of a widget of that type on this
//                             dashboard, or null: whether there is a map here
//                             to show something on
//       kept(type)            what the first widget of that type on this
//                             dashboard keeps, as { settings, save(patch) },
//                             or null: how several widgets share one thing
//                             (a family's people, kept by its calendar, read
//                             by its chores and meals). Read it inside
//                             refresh(): the widget is drawn again whenever
//                             that widget saves
//       setTitle(text)        change the heading (unless the user set their own)
//       sources(kind)         promise of the configured sources of that kind
//       action(source, name, params)   run a source action on the server
//       toast(text)           show a short message
// Anyone may also call listRow, actionButton, choice and facts, below.
//       number(key, value, options)   a number that rolls to its new value
//       chart(key, data)      a time chart that updates in place
//       map(key, options)     a real map, with lines and marks laid on it
//       notice()              a brief glow round the widget: something happened
//                             (those four are the kit: see client/kit.js, which
//                             also gives every widget icon() and sparkline(),
//                             and client/graphics.js, which gives gauge(),
//                             ring(), partsRing(), rankBars(), columns(),
//                             dayGrid(), timeline(), photo(), cards(), tag(),
//                             badge() and celebrate())
function registerWidget(type, definition) {
  widgetTypes.set(type, { title: "", size: [4, 3], settings: [], ...definition, type });
  if (definition.styles) document.head.append(element("style", "", definition.styles));
}

function message(text) {
  return element("div", "message", text);
}

// A row for list-style widgets. With onTap it is a button.
function listRow({ figure, main, aside, onTap, clamp = true }) {
  const row = element(onTap ? "button" : "div", "list-row");
  if (onTap) {
    row.type = "button";
    row.addEventListener("click", onTap);
  }
  // Each part may be text or a node (an icon beside a word, a rolling number).
  const part = (className, value) => {
    const node = element("span", className);
    node.append(value);
    return node;
  };
  if (figure !== undefined) row.append(part("figure", figure));
  row.append(part(clamp ? "grow clamp" : "grow", main));
  if (aside !== undefined) row.append(part("aside", aside));
  return row;
}

function actionButton(label, onTap, className = "button") {
  const button = element("button", className, label);
  button.type = "button";
  button.addEventListener("click", onTap);
  return button;
}

// A row of choices of which one is picked: a chart's range, which list to
// show. `options` is [[value, label], ...]; onPick is given the value.
// On a widget filling the screen, the first row showing is also gone through
// by swiping sideways (see swipeChoices); put data-noswipe on anything of
// your own there that needs a sideways drag.
function choice(options, current, onPick) {
  const row = element("div", "choice");
  for (const [value, label] of options) {
    const button = actionButton(label, () => onPick(value), "choice-option");
    button.setAttribute("aria-pressed", String(value === current));
    row.append(button);
  }
  return row;
}

// Facts side by side, each a small label over its value: the top of a page of
// detail. `pairs` is [[label, value], ...]; a value may be text or a node, and
// a pair with no value is left out.
function facts(pairs) {
  const grid = element("div", "facts");
  for (const [label, value] of pairs) {
    if (value === undefined || value === null || value === "") continue;
    const fact = element("div", "fact");
    const shown = element("div", "fact-value");
    shown.append(value);
    fact.append(element("div", "fact-label", label), shown);
    grid.append(fact);
  }
  return grid;
}

// Line icons drawn as SVG paths on a 24 x 24 grid.
const ICON_PATHS = {
  back: "M15 5l-7 7 7 7",
  settings: "M4 7h9 M17 7h3 M4 17h3 M11 17h9 M15 4.5v5 M9 14.5v5",
  close: "M6 6l12 12 M18 6L6 18",
  move: "M12 4v16 M8 8l4-4 4 4 M8 16l4 4 4-4",
};

function lineIcon(name) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("class", "line-icon");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", ICON_PATHS[name]);
  svg.append(path);
  return svg;
}

function iconButton(name, label, onTap) {
  const button = actionButton("", onTap, "icon-button");
  button.setAttribute("aria-label", label);
  button.append(lineIcon(name));
  return button;
}

function loadSources() {
  sourcesPromise ??= fetch("/api/sources")
    .then((response) => response.json())
    .then((body) => body.sources);
  return sourcesPromise;
}

// ---- Source data held by this board ----
//
// What each source last returned is kept here, so that a widget redrawn (by a
// tap that maximises it, say) has its data at once and widgets that share a
// source share one request. A copy older than a moment is checked again in
// the background, and when newer data arrives, by that check or because the
// server said the source has changed, every widget that uses it is redrawn.

// A copy this recent is not checked again.
const SOURCE_FRESH_MS = 3000;
const sourceData = new Map(); // key -> { name, values, entry, at, used, pending }

function sourceKey(name, values) {
  return `${name}?${new URLSearchParams(values ?? {})}`;
}

// Ask the server, once however many widgets want it. Redraws whoever uses the
// source if what comes back is newer than what was held.
function fetchSource(name, values) {
  const key = sourceKey(name, values);
  const held = sourceData.get(key) ?? { name, values, used: Date.now() };
  sourceData.set(key, held);
  held.pending ??= loadSourceEntry(name, values)
    .then((entry) => {
      const newer = held.entry && held.entry.fetched_at !== entry.fetched_at;
      held.entry = entry;
      held.at = Date.now();
      if (newer) redrawUsersOf(name);
      return entry;
    })
    .finally(() => (held.pending = null));
  return held.pending;
}

async function heldSource(name, values) {
  const held = sourceData.get(sourceKey(name, values));
  if (held) held.used = Date.now();
  if (!held?.entry) return fetchSource(name, values);
  if (Date.now() - held.at > SOURCE_FRESH_MS) fetchSource(name, values).catch(() => {});
  return held.entry;
}

// Many copies of a source may arrive together (every player in a league), so
// the widgets that use it are drawn once for all that come within a moment.
const REDRAW_TOGETHER_MS = 60;
const toRedraw = new Set();
let redrawTimer = null;

function redrawUsersOf(name) {
  toRedraw.add(name);
  redrawTimer ??= setTimeout(() => {
    redrawTimer = null;
    const names = [...toRedraw];
    toRedraw.clear();
    redrawNow(names);
  }, REDRAW_TOGETHER_MS);
}

function redrawNow(names) {
  if (tabList().some((tab) => names.includes(tab.when?.source))) followMoment();
  for (const instance of instances.values()) {
    if (!names.some((name) => instance.sources.has(name))) continue;
    for (const entry of instance.tasks) {
      if (isOnScreen() || mayDrawUnseen()) entry.run();
      else entry.missed = true;
    }
  }
}

// The server fetched a source again. If its data changed, fetch it, which
// redraws its users; if not, only the "Refreshed" times need to move on.
// `copy` says which of its copies that was: one symbol's, one player's.
function sourceRefreshed({ name, fetched_at: fetchedAt, changed, copy }) {
  for (const held of sourceData.values()) {
    if (held.name !== name || !held.entry) continue;
    if (copy !== undefined && held.entry.copy !== undefined && held.entry.copy !== copy) continue;
    if (!changed) {
      held.entry.fetched_at = fetchedAt;
      held.at = Date.now();
    } else if (isOnScreen() || mayDrawUnseen()) {
      fetchSource(held.name, held.values).catch(() => {});
    } else {
      held.at = 0;
    }
  }
  if (changed) return;
  for (const instance of instances.values()) {
    if (!instance.refreshed.has(name)) continue;
    instance.refreshed.set(name, fetchedAt);
    showRefreshed(instance);
  }
}

// ---- Ready before it is looked at ----
//
// While somebody is using the display, the shell tells the dashboards on each
// side of the one in view to get ready ("get-ready", every so often), and one
// that is on its way into view the moment it is sent for. Getting ready asks
// for whatever has gone out of date and, for a neighbour, draws it, so that a
// swipe arrives at a dashboard that is already up to date.

// How long one word from the shell lets a dashboard draw out of sight.
const DRAW_UNSEEN_MS = 20000;
// What no widget has read for this long (a game once opened) is left alone.
const STILL_USED_MS = 20 * 60000;
// Until the server has said how often its sources are fetched.
const USUAL_PERIOD_SECONDS = 60;
let drawUnseenUntil = 0;

function mayDrawUnseen() {
  return Date.now() < drawUnseenUntil;
}

function runMissed() {
  for (const instance of instances.values()) {
    instance.tasks.filter((entry) => entry.missed).forEach((entry) => entry.run());
  }
}

// Ask again for what is known to have changed, or was last checked longer ago
// than its source's own period. What comes back newer is drawn.
function checkOverdue() {
  const now = Date.now();
  for (const held of sourceData.values()) {
    if (!held.entry || now - held.used > STILL_USED_MS) continue;
    const period = (refreshPeriods?.get(held.name) ?? USUAL_PERIOD_SECONDS) * 1000;
    if (now - held.at > period) fetchSource(held.name, held.values).catch(() => {});
  }
}

function getReady({ draw }) {
  drawUnseenUntil = draw ? Date.now() + DRAW_UNSEEN_MS : 0;
  if (draw) runMissed();
  checkOverdue();
}

function forgetSource(name) {
  for (const [key, held] of sourceData) if (held.name === name) sourceData.delete(key);
}

async function runSourceAction(source, action, params = {}) {
  const response = await fetch(`/api/data/${encodeURIComponent(source)}/actions/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(params),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error ?? "That did not work");
  // An action (Refresh, say) makes whatever is held out of date.
  forgetSource(source);
  return body;
}

// ---- Toasts and sheets ----

function toast(text, actionLabel, action) {
  const node = byId("toast");
  node.replaceChildren(element("span", "", text));
  if (actionLabel) {
    node.append(
      actionButton(
        actionLabel,
        () => {
          node.hidden = true;
          action();
        },
        ""
      )
    );
  }
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (node.hidden = true), TOAST_MS);
}

function closeSheet() {
  byId("sheet").hidden = true;
  byId("sheet-content").replaceChildren();
}

function openSheet(title, build, wide = false, page = false) {
  const content = byId("sheet-content");
  content.replaceChildren();
  byId("sheet-title").textContent = title;
  byId("sheet").classList.toggle("wide", wide);
  // A page to read, or a form such as a widget's settings, which Clank leaves alone.
  if (page) byId("sheet").dataset.page = "";
  else delete byId("sheet").dataset.page;
  byId("sheet").hidden = false;
  build(content, closeSheet);
}

// ---- Pages of detail ----
//
// A widget filling the screen can open a page over itself for one of its
// items: a game, a day, a row. Pages stack, and Back takes the top one away.
// A small widget cannot be tapped into, so there the page is a sheet.

function openDetail(instance, title, build, { live = false } = {}) {
  if (instance.widget.id !== maximizedId) return openSheet(title, build, true, true);
  const page = element("div", "widget-detail");
  const content = element("div", "detail-content");
  const entry = { title, content, build, live };
  entry.close = () => {
    page.remove();
    instance.details = instance.details.filter((other) => other !== entry);
  };
  const header = element("div", "detail-header");
  header.append(iconButton("back", "Back", entry.close), element("h2", "", title));
  page.append(header, content);
  instance.details.push(entry);
  instance.node.append(page);
  fillDetail(entry, content);
}

// Run a page's build into `target`, showing in words whatever goes wrong.
function fillDetail(entry, target) {
  return Promise.resolve()
    .then(() => entry.build(target, entry.close))
    .catch((error) => target.replaceChildren(message(error.message)));
}

// The widget has new data: build its live pages again, off screen, and swap
// the result in without losing the place.
function refillDetails(instance) {
  for (const entry of instance.details) {
    if (!entry.live) continue;
    const fresh = element("div");
    fillDetail(entry, fresh).then(() => {
      const place = entry.content.scrollTop;
      entry.content.replaceChildren(...fresh.childNodes);
      entry.content.scrollTop = place;
    });
  }
}

byId("sheet-close").addEventListener("click", closeSheet);
byId("sheet").addEventListener("click", (event) => {
  if (event.target === byId("sheet")) closeSheet();
});

// ---- Saving and loading ----

// Which settings are a widget's own to keep, by the widget's id: the ones
// its type lists as hidden (state the widget keeps) or marks personal (what
// a person has put in: their team, their league). The server saves those in
// the dashboard's companion file, which is not shared, and the rest in the
// layout.
function personalSettings() {
  const own = {};
  for (const widget of layout.widgets) {
    const fields = widgetTypes.get(widget.type)?.settings ?? [];
    const keys = fields.filter((field) => field.type === "hidden" || field.personal).map((field) => field.key);
    if (keys.length) own[widget.id] = keys;
  }
  return own;
}

async function saveLayout() {
  saveTimer = null;
  // The board's own way: this may be a person's change, made just before Clank pressed something.
  const response = await ownFetch(boardUrl, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...layout, personal: personalSettings() }),
  });
  if (!response.ok) toast("Could not save changes");
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveLayout, SAVE_DELAY_MS);
}

async function fetchLayout() {
  const response = await fetch(boardUrl, { cache: "no-store" });
  if (!response.ok) throw new Error("This dashboard could not be loaded");
  return response.json();
}

// The file changed on the server: another screen edited it, or Claude did.
async function reloadLayout() {
  if (saveTimer !== null || gestureActive) return;
  const remote = await fetchLayout();
  if (JSON.stringify(remote) !== JSON.stringify(layout)) applyLayout(remote);
  // Said soon, so that Clank learns his change to the layout has arrived.
  setTimeout(reportScreen, FIRST_REPORT_MS);
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  if (event.data?.type === "layout-changed") reloadLayout();
  if (event.data?.type === "source") sourceRefreshed(event.data);
  if (event.data?.type === "get-ready" && !isOnScreen()) getReady(event.data);
  // Another dashboard, or Clank, sent the display here with something in mind.
  if (event.data?.type === "arrive") arrive(event.data);
  // Clank asked for a widget to fill the screen, or for none to.
  if (event.data?.type === "maximize" && !editing) {
    if (maximizedId !== null && maximizedId !== event.data.id) restoreWidget();
    if (event.data.id && maximizedId !== event.data.id) maximizeWidget(event.data.id);
  }
  // Clank was asked for a closer look at a graph.
  if (event.data?.type === "zoom") zoomAsked(event.data);
  // Clank looks at what is here, or does something on it (hands.js).
  if (event.data?.type === "hand") handAsked(event.data);
});

// ---- Looking closer at a graph, when asked ----
//
// A graph that fills the screen is zoomed by hand on the graph itself
// (zoom.js). This is the same from Clank: the request finds the graph, and
// what it then shows, in words, goes back to the server.

const ZOOM_WAIT_MS = 4000;
// One with nothing to zoom answers later than one that has, so that the
// display the person is at is the one heard.
const ZOOM_REFUSES_MS = 900;

// The graphs on the page the person is looking at that can be zoomed.
function graphsInView() {
  const instance = instances.get(maximizedId);
  if (!instance) return [];
  const page = instance.details.at(-1)?.content ?? instance.body;
  return [...page.querySelectorAll(".kit-chart, .graph-plot, .kit-map, .graph-sheet-picture")].filter((node) => node.zoomer && node.offsetParent && node.zoomer.can());
}

// Which one is meant: the one whose name has the most of the words given,
// else the one with the most of itself on screen.
function graphMeant(graphs, words) {
  const wanted = String(words ?? "").toLowerCase().split(/\W+/).filter((word) => word.length > 2);
  const score = (node) => {
    const name = node.zoomer.name().toLowerCase();
    const box = node.getBoundingClientRect();
    const tall = Math.max(Math.min(box.bottom, innerHeight) - Math.max(box.top, 0), 0);
    return wanted.filter((word) => name.includes(word)).length + Math.min((box.width * tall) / (innerWidth * innerHeight), 0.99);
  };
  return graphs.reduce((best, node) => (score(node) > score(best) ? node : best));
}

async function zoomAsked({ id, widget, graph, request }) {
  const answer = (result) =>
    fetch("/api/zoom/answer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, result }) }).catch(() => {});
  const pause = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));
  try {
    if (editing) throw new Error("The dashboard is being edited.");
    if (widget && maximizedId !== widget) {
      if (!layout.widgets.some((other) => other.id === widget)) throw new Error(`There is no widget "${widget}" on this dashboard.`);
      if (maximizedId !== null) restoreWidget();
      maximizeWidget(widget);
    }
    if (maximizedId === null) throw new Error("No graph fills the screen. Give the id of the widget whose graph is meant.");
    // One just opened is a moment drawing.
    const until = Date.now() + (widget ? ZOOM_WAIT_MS : 600);
    while (!graphsInView().length && Date.now() < until) await pause(80);
    const graphs = graphsInView();
    if (!graphs.length) throw new Error("There is no graph to zoom in what fills the screen.");
    const said = await graphMeant(graphs, graph).zoomer.act(request);
    answer({ ok: true, said });
    setTimeout(reportScreen, 700);
  } catch (error) {
    await pause(ZOOM_REFUSES_MS);
    answer({ ok: false, said: error.message });
  }
}

// ---- Mounting widgets ----

function signatureOf(widget) {
  return JSON.stringify([widget.type, widget.settings]);
}

function settingsWithDefaults(definition, widget) {
  const defaults = Object.fromEntries(
    definition.settings.filter((field) => "default" in field).map((field) => [field.key, field.default])
  );
  return { ...defaults, ...widget.settings };
}

// Landscape uses x/y/w/h on the grid. Portrait stacks the widgets, so it keeps
// its own height and order (portraitRows, portraitOrder) and leaves the grid alone.
function place(instance) {
  const { x, y, w, h, portraitRows, portraitOrder } = instance.widget;
  instance.node.style.gridColumn = `${x + 1} / span ${w}`;
  instance.node.style.gridRow = `${y + 1} / span ${h}`;
  instance.node.style.order = portraitOrder ?? y * COLUMNS + x;
  instance.node.style.setProperty("--rows", portraitRows ?? h);
}

function showTitle(instance, fallback) {
  const { title, showTitle: visible = true } = instance.widget.settings;
  const text = fillValues(title, instance) || fallback || "";
  instance.title.textContent = text;
  instance.title.hidden = !visible || !text;
}

const stampTime = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const stampDay = new Intl.DateTimeFormat([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// Show when a widget's data was last fetched. With several sources it is the
// oldest of them, so the time never flatters data that has gone stale.
// The stamp shows the newest fetch among a widget's sources: one that changes
// rarely (an account, a league list) is not old just because it was fetched
// long ago. If any source is overdue for its own period, the oldest is shown.
function showRefreshed(instance) {
  const times = [...instance.refreshed.values()];
  const overdue = refreshPeriods && [...instance.refreshed].some(([name, fetchedAt]) => isOverdue(name, fetchedAt));
  const when = new Date((overdue ? Math.min(...times) : Math.max(...times)) * 1000);
  const today = when.toDateString() === new Date().toDateString();
  instance.stamp.textContent = `Refreshed ${(today ? stampTime : stampDay).format(when)}`;
  instance.stamp.hidden = false;
  markStale(instance);
}

// Data is stale when it is three of its source's refresh periods old (and at
// least this long): the source is failing, or the display has lost the server.
// The widget keeps showing what it has, with a quiet mark that it is old.
const STALE_PERIODS = 3;
const STALE_AT_LEAST_SECONDS = 180;
let refreshPeriods = null; // source name -> its refresh_seconds

function isOverdue(name, fetchedAt) {
  const now = Date.now() / 1000;
  return now - fetchedAt > Math.max(STALE_PERIODS * (refreshPeriods.get(name) ?? 0), STALE_AT_LEAST_SECONDS);
}

async function markStale(instance) {
  const first = !refreshPeriods;
  refreshPeriods ??= new Map((await loadSources()).map((source) => [source.name, source.refresh_seconds]));
  const stale = [...instance.refreshed].some(([name, fetchedAt]) => isOverdue(name, fetchedAt));
  instance.node.classList.toggle("stale", stale);
  // The periods were not known when the stamp was first written.
  if (first && stale) showRefreshed(instance);
}

setInterval(() => {
  for (const instance of instances.values()) if (instance.refreshed.size) markStale(instance);
}, 30000);

// Save a change to what a widget keeps, whoever asked: the widget itself or
// another one here that shares it. Every other widget showing that reads what
// this type keeps is drawn again, and so is the keeper when it was not the
// one that asked.
function keep(widget, patch, asker) {
  // Clank goes about a dashboard; what is kept in it is the person's to change.
  if (handOn()) return refuseHand();
  widget.settings = { ...widget.settings, ...patch };
  const shown = instances.get(widget.id);
  if (shown) {
    Object.assign(shown.settings ?? {}, patch);
    shown.signature = signatureOf(widget);
  }
  scheduleSave();
  for (const instance of instances.values()) {
    if (instance === asker) continue;
    if (instance !== shown && !instance.keepers.has(widget.type)) continue;
    for (const entry of instance.tasks) entry.run();
  }
}

function createContext(instance, definition) {
  const { body } = instance;
  const settings = settingsWithDefaults(definition, instance.widget);
  instance.settings = settings;
  for (const [key, value] of Object.entries(settings)) {
    settings[key] = Array.isArray(value) ? value.map((item) => fillValues(item, instance)) : fillValues(value, instance);
  }
  const maximized = instance.widget.id === maximizedId;
  // A list that fills the screen has room for far more than its usual count.
  if (maximized && "count" in settings) settings.count = MAXIMIZED_COUNT;
  const guarded = (task) => () =>
    Promise.resolve()
      .then(task)
      .catch((error) => {
        console.warn(`${definition.type}: ${error.message}`);
        if (!body.childElementCount) body.replaceChildren(message(error.message));
      });
  return {
    body,
    settings,
    maximized,
    async load(name, values) {
      instance.sources.add(name);
      const entry = await heldSource(name, values);
      instance.refreshed.set(name, entry.fetched_at);
      showRefreshed(instance);
      // A copy, because every widget that uses the source is handed the same data.
      return structuredClone(entry.data);
    },
    refresh(seconds, task) {
      const entry = { missed: false, seconds, lastRun: 0 };
      entry.run = () => {
        entry.missed = false;
        entry.lastRun = Date.now();
        guarded(task)().then(() => refillDetails(instance));
      };
      instance.tasks.push(entry);
      entry.run();
      instance.intervals.push(
        setInterval(() => (isOnScreen() ? entry.run() : (entry.missed = true)), seconds * 1000)
      );
    },
    every(milliseconds, task) {
      const run = guarded(task);
      run();
      instance.intervals.push(setInterval(run, milliseconds));
    },
    save(patch) {
      keep(instance.widget, patch, instance);
    },
    kept(type) {
      const widget = layout.widgets.find((other) => other.type === type);
      const kind = widgetTypes.get(type);
      if (!widget || !kind) return null;
      const own = widget.id === instance.widget.id;
      if (!own) instance.keepers.add(type);
      return { settings: own ? settings : settingsWithDefaults(kind, widget), save: (patch) => keep(widget, patch, instance) };
    },
    detail: (title, build, options) => openDetail(instance, title, build, options),
    expand: (title, build) => openDetail(instance, title, build),
    ask: askClank,
    open: openOutside,
    picked(topic) {
      instance.topics.add(topic);
      return valueOf(topic);
    },
    pick: setPick,
    go: goTo,
    here: (type) => layout.widgets.find((widget) => widget.type === type)?.id ?? null,
    setTitle: (text) => showTitle(instance, text),
    sources: (kind) => loadSources().then((sources) => sources.filter((source) => source.kind === kind)),
    action: runSourceAction,
    toast,
    number: instance.kit.number,
    chart: instance.kit.chart,
    map: instance.kit.map,
    notice: instance.kit.notice,
  };
}

// Hand Clank a request as if it had been typed. The shell around the
// dashboards sends it; a dashboard opened by itself has nobody to ask.
function askClank(text) {
  if (handOn()) return refuseHand();
  if (window.parent === window) return toast("Clank is only there on the display itself.");
  window.parent.postMessage({ type: "ask", text: String(text).slice(0, 2000) }, location.origin);
}

// Open a web link outside the display: in the tablet's own apps where the
// display runs inside Clank's Android app, otherwise in a new tab.
function openOutside(url) {
  if (!/^https?:\/\//.test(url)) return;
  if (handOn()) return refuseHand();
  const shell = window.parent.ClankShell ?? window.ClankShell;
  if (shell) shell.openLink(url);
  else window.open(url, "_blank", "noopener");
}

function unmount(id) {
  const instance = instances.get(id);
  if (!instance) return;
  instance.intervals.forEach(clearInterval);
  instance.kit.discard();
  instance.node.remove();
  instances.delete(id);
}

function mount(widget) {
  const definition = widgetTypes.get(widget.type);
  const node = element("section", "widget tile");
  // Which kind of widget this is, for a look that dresses one kind its own
  // way (see themes.css).
  node.dataset.type = widget.type;
  const title = element("header", "widget-title label");
  const body = element("div", "widget-body");
  const tools = element("div", "widget-tools");
  const stamp = element("div", "widget-stamp");
  stamp.hidden = true;
  const grip = element("span", "move-grip");
  grip.append(lineIcon("move"));
  const handles = ["nw", "ne", "sw", "se"].map((corner) => {
    const handle = element("span", `resize-handle ${corner}`);
    handle.dataset.corner = corner;
    return handle;
  });
  const instance = {
    widget,
    node,
    body,
    title,
    stamp,
    // source name -> when the server fetched what this widget is showing
    refreshed: new Map(),
    // The sources this widget has loaded, so it can be redrawn when one changes.
    sources: new Set(),
    intervals: [],
    tasks: [],
    // What is picked that this widget reads, and that its settings were
    // filled with.
    topics: new Set(),
    fills: new Set(),
    // The types of widget here whose kept things this one reads.
    keepers: new Set(),
    signature: signatureOf(widget),
    // What the kit remembers between drawings: rolling numbers, charts.
    kit: widgetKit(node),
    // The pages of detail open over the widget, the top one last.
    details: [],
  };
  tools.append(
    grip,
    iconButton("settings", "Widget settings", () => openSettings(instance)),
    iconButton("close", "Remove widget", () => removeWidget(instance))
  );
  node.append(title, body, stamp, tools, ...handles);
  if (widget.id === maximizedId) {
    node.classList.add("maximized");
    const close = iconButton("close", "Back to the dashboard", restoreWidget);
    close.classList.add("maximize-close");
    node.append(close);
    swipeChoices(instance);
  }
  // A tap on a small widget makes it fill the screen; once it does, taps reach
  // what is inside it. Scrolling never counts as a tap, and buttons and form
  // fields work in place either way.
  node.addEventListener(
    "click",
    (event) => {
      if (editing || maximizedId !== null || event.target.closest(DIRECT_CONTROLS)) return;
      event.stopPropagation();
      event.preventDefault();
      maximizeWidget(widget.id);
    },
    true
  );
  node.addEventListener("pointerdown", (event) => {
    if (event.target.closest("button")) return;
    // A corner resizes from that corner; anywhere else moves the widget.
    startGesture(event, instance, event.target.dataset.corner ?? "move");
  });
  const chosen = widget.settings?.accent;
  const accent = ACCENTS.includes(chosen) ? `var(--${chosen})` : definition?.accent;
  if (accent) {
    node.style.setProperty("--accent", accent);
    // The same again for the tile's own dress, which may turn the accent round.
    node.style.setProperty("--tile-accent", accent);
  }
  const dress = widget.settings?.dress ?? definition?.dress;
  if (DRESSES.some(([name]) => name && name === dress)) node.dataset.dress = dress;
  node.style.setProperty("--index", shownWidgets().indexOf(widget));
  instances.set(widget.id, instance);
  place(instance);
  grid.append(node);
  if (!definition) {
    body.append(message(`Unknown widget type: ${widget.type}`));
    return;
  }
  showTitle(instance, definition.title);
  try {
    definition.render(createContext(instance, definition));
  } catch (error) {
    body.replaceChildren(message(error.message));
  }
}

// A widget filling the screen whose page has a row of choices (Month, Week,
// Day; one river or another) is gone through with a sideways swipe as well as
// by tapping the row: a swipe to the left picks the next choice, to the right
// the one before, and stops at either end. While there is such a row the
// widget keeps sideways swipes for itself (see .widget.swipes in the
// stylesheet); without one they still move between dashboards. A swipe that
// starts on a map, a chart, a field or something that scrolls sideways is
// left to that.
const SWIPE_MIN_PX = 60;
const SWIPE_MAX_MS = 700;
const SWIPE_LEFT_ALONE = ".kit-map, .uplot, input, textarea, select, [data-noswipe]";

function swipeChoices(instance) {
  const { node } = instance;
  // The row that a swipe works: the first one showing on the top page.
  const row = () => {
    const page = instance.details.at(-1)?.content ?? instance.body;
    return [...page.querySelectorAll(".choice")].find((found) => found.offsetParent && found.children.length > 1) ?? null;
  };
  // Looked for once a frame at most, however much the widget redraws.
  let due = false;
  const watch = new MutationObserver(() => {
    if (due) return;
    due = true;
    requestAnimationFrame(() => {
      due = false;
      node.classList.toggle("swipes", row() !== null);
    });
  });
  watch.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
  const scrollsSideways = (target) => {
    for (let at = target; at && at !== node; at = at.parentElement) {
      if (at.scrollWidth > at.clientWidth + 4 && /auto|scroll/.test(getComputedStyle(at).overflowX)) return true;
    }
    return false;
  };
  let began = null;
  node.addEventListener("pointerdown", (event) => {
    began = null;
    if (!event.isPrimary || !row() || event.target.closest(SWIPE_LEFT_ALONE) || scrollsSideways(event.target)) return;
    began = { x: event.clientX, y: event.clientY, at: Date.now() };
  });
  node.addEventListener("pointercancel", () => (began = null));
  node.addEventListener("pointerup", (event) => {
    const from = began;
    began = null;
    if (!from || Date.now() - from.at > SWIPE_MAX_MS) return;
    const across = event.clientX - from.x;
    const down = event.clientY - from.y;
    if (Math.abs(across) < SWIPE_MIN_PX || Math.abs(across) < 1.5 * Math.abs(down)) return;
    // Lifting the finger must not also press whatever it ended on.
    const swallow = (click) => {
      click.stopPropagation();
      click.preventDefault();
    };
    document.addEventListener("click", swallow, true);
    setTimeout(() => document.removeEventListener("click", swallow, true), 50);
    const options = [...(row()?.children ?? [])];
    const now = options.findIndex((option) => option.getAttribute("aria-pressed") === "true");
    const next = options[now + (across < 0 ? 1 : -1)];
    // Pressed after the swallowing is over, so that this press goes through.
    if (now >= 0 && next) setTimeout(() => next.click(), 60);
  });
}

// Filling the screen with a widget, and putting it back, redraws it at its new
// size, and the stylesheet eases it in. (The browser's view transitions made
// it grow from one to the other, but on the tablet they drew fewer than half
// the frames, with stalls of a quarter of a second.)
function maximizeWidget(id) {
  const widget = layout.widgets.find((other) => other.id === id);
  if (!widget) return;
  maximizedId = id;
  // A widget on another tab brings its tab with it.
  if (tabList().length > 1 && tabOf(widget) !== currentTab) {
    currentTab = tabOf(widget);
    return applyLayout(layout);
  }
  remount(widget);
}

function restoreWidget() {
  const widget = layout.widgets.find((other) => other.id === maximizedId);
  maximizedId = null;
  if (!widget) return;
  remount(widget);
  // Back in its place at once, not after the wait its turn has when a whole
  // dashboard first appears.
  instances.get(widget.id)?.node.style.setProperty("--index", 0);
}

function remount(widget) {
  unmount(widget.id);
  mount(widget);
}

function applyLayout(next) {
  if (next !== layout) layoutTakenAt = Date.now();
  layout = next;
  document.title = layout.title || boardName;
  document.documentElement.dataset.flavor = layout.flavor ?? "mocha";
  drawTabs();
  for (const widget of layout.widgets) widget.settings ??= {};
  const ids = new Set(shownWidgets().map((widget) => widget.id));
  for (const id of [...instances.keys()]) {
    if (!ids.has(id)) unmount(id);
  }
  for (const widget of shownWidgets()) {
    const instance = instances.get(widget.id);
    if (instance && instance.signature === signatureOf(widget)) {
      instance.widget = widget;
      place(instance);
    } else {
      remount(widget);
    }
  }
}

onScreenChange((visible) => {
  if (!visible) return;
  runMissed();
  checkOverdue();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  for (const instance of instances.values()) {
    for (const entry of instance.tasks) {
      if (Date.now() - entry.lastRun >= entry.seconds * 1000) entry.run();
    }
  }
});

// ---- Edit mode: move, resize, add, remove ----

function setEditing(next) {
  if (next) restoreWidget();
  editing = next;
  document.body.classList.toggle("editing", editing);
  byId("toolbar").hidden = !editing;
}

function collides(box, ignoredId) {
  return shownWidgets().some(
    (other) =>
      other.id !== ignoredId &&
      box.x < other.x + other.w &&
      other.x < box.x + box.w &&
      box.y < other.y + other.h &&
      other.y < box.y + box.h
  );
}

function clamp(value, low, high) {
  return Math.min(Math.max(value, low), high);
}

// Distance in pixels between the starts of neighbouring cells.
function cellStep() {
  const style = getComputedStyle(grid);
  const gap = parseFloat(style.columnGap);
  const width = grid.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  const height = grid.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
  return { x: (width + gap) / COLUMNS, y: (height + gap) / ROWS };
}

function placeBox(node, box) {
  node.style.gridColumn = `${box.x + 1} / span ${box.w}`;
  node.style.gridRow = `${box.y + 1} / span ${box.h}`;
}

// Follow a pointer from pointerdown to release: onMove(dx, dy) on every move, onEnd() once.
function trackPointer(event, node, onMove, onEnd) {
  gestureActive = true;
  node.setPointerCapture(event.pointerId);
  node.classList.add("dragging");
  const move = (moveEvent) => onMove(moveEvent.clientX - event.clientX, moveEvent.clientY - event.clientY);
  const finish = () => {
    node.removeEventListener("pointermove", move);
    node.removeEventListener("pointerup", finish);
    node.removeEventListener("pointercancel", finish);
    node.classList.remove("dragging");
    node.style.transform = "";
    node.style.width = "";
    node.style.height = "";
    gestureActive = false;
    onEnd();
    scheduleSave();
  };
  node.addEventListener("pointermove", move);
  node.addEventListener("pointerup", finish);
  node.addEventListener("pointercancel", finish);
}

function overlaps(a, b) {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

// Where every widget ends up when widget `id` is resized to `next`, working
// from the boxes as they were when the drag began. Neighbours on the side that
// grew give way, and neighbours on a side that shrank take up the room.
// Returns null when a neighbour cannot shrink any further.
function reflowAround(startBoxes, id, next) {
  const before = startBoxes.get(id);
  const boxes = new Map([...startBoxes].map(([key, box]) => [key, { ...box }]));
  boxes.set(id, { ...next });
  const edges = (box) => ({ left: box.x, top: box.y, right: box.x + box.w, bottom: box.y + box.h });
  const was = edges(before);
  const now = edges(next);

  for (const [key, box] of boxes) {
    if (key === id || !overlaps(box, next)) continue;
    const its = edges(box);
    // Each way this neighbour could get out of the way, by which side of the
    // resized widget it started on.
    const options = [];
    if (its.left >= was.right) options.push({ ...box, x: now.right, w: its.right - now.right });
    if (its.right <= was.left) options.push({ ...box, w: now.left - its.left });
    if (its.top >= was.bottom) options.push({ ...box, y: now.bottom, h: its.bottom - now.bottom });
    if (its.bottom <= was.top) options.push({ ...box, h: now.top - its.top });
    const possible = options.filter((option) => option.w >= 1 && option.h >= 1);
    if (!possible.length) return null;
    // Take the one that costs the neighbour the least area.
    possible.sort((a, b) => b.w * b.h - a.w * a.h);
    Object.assign(box, possible[0]);
  }

  const isFree = (candidate, key) =>
    [...boxes].every(([otherKey, other]) => otherKey === key || !overlaps(candidate, other));
  const growInto = (key, box, grown) => {
    if (isFree(grown, key)) Object.assign(box, grown);
  };
  for (const [key, box] of boxes) {
    if (key === id) continue;
    const its = edges(box);
    const alongside = its.top < was.bottom && its.bottom > was.top;
    const inLine = its.left < was.right && its.right > was.left;
    if (now.right < was.right && its.left === was.right && alongside) {
      growInto(key, box, { ...box, x: now.right, w: its.right - now.right });
    }
    if (now.left > was.left && its.right === was.left && alongside) {
      growInto(key, box, { ...box, w: now.left - its.left });
    }
    if (now.bottom < was.bottom && its.top === was.bottom && inLine) {
      growInto(key, box, { ...box, y: now.bottom, h: its.bottom - now.bottom });
    }
    if (now.top > was.top && its.bottom === was.top && inLine) {
      growInto(key, box, { ...box, h: now.top - its.top });
    }
  }
  return boxes;
}

// The widget (other than `ignoredId`) whose box, as given in `boxes`, contains
// the grid cell under a point on screen; null if there is none.
function widgetAt(clientX, clientY, boxes, ignoredId, step) {
  const area = grid.getBoundingClientRect();
  const style = getComputedStyle(grid);
  const column = Math.floor((clientX - area.left - parseFloat(style.paddingLeft)) / step.x);
  const row = Math.floor((clientY - area.top - parseFloat(style.paddingTop)) / step.y);
  for (const [id, box] of boxes) {
    const inside = column >= box.x && column < box.x + box.w && row >= box.y && row < box.y + box.h;
    if (id !== ignoredId && inside) return id;
  }
  return null;
}

// Landscape: the widget follows the finger and redraws at its new size as it
// goes, while an outline shows the grid cells it will snap to on release.
// `mode` is "move" or the corner being dragged ("nw", "ne", "sw", "se").
// Resizing makes the neighbours give way or fill in as you drag; moving onto
// another widget swaps the two.
function gridGesture(event, instance, mode) {
  const { node, widget } = instance;
  const start = { x: widget.x, y: widget.y, w: widget.w, h: widget.h };
  const step = cellStep();
  const size = node.getBoundingClientRect();
  let target = start;
  const startBoxes = new Map(
    shownWidgets().map((other) => [other.id, { x: other.x, y: other.y, w: other.w, h: other.h }])
  );
  const outline = element("div", "drop-target");
  placeBox(outline, target);
  grid.append(outline);

  trackPointer(
    event,
    node,
    (dx, dy) => {
      const columns = Math.round(dx / step.x);
      const rows = Math.round(dy / step.y);
      let next;
      if (mode === "move") {
        node.style.transform = `translate(${dx}px, ${dy}px)`;
        next = {
          ...start,
          x: clamp(start.x + columns, 0, COLUMNS - start.w),
          y: clamp(start.y + rows, 0, ROWS - start.h),
        };
      } else {
        // `mode` names the corner being dragged: its two edges follow the finger
        // and the opposite corner stays where it is.
        next = { ...start };
        let shiftX = 0;
        let shiftY = 0;
        let width = size.width;
        let height = size.height;
        if (mode.includes("e")) {
          width = size.width + dx;
          next.w = clamp(start.w + columns, 1, COLUMNS - start.x);
        } else {
          shiftX = Math.min(dx, size.width - step.x / 2);
          width = size.width - shiftX;
          next.x = clamp(start.x + columns, 0, start.x + start.w - 1);
          next.w = start.w + start.x - next.x;
        }
        if (mode.includes("s")) {
          height = size.height + dy;
          next.h = clamp(start.h + rows, 1, ROWS - start.y);
        } else {
          shiftY = Math.min(dy, size.height - step.y / 2);
          height = size.height - shiftY;
          next.y = clamp(start.y + rows, 0, start.y + start.h - 1);
          next.h = start.h + start.y - next.y;
        }
        node.style.transform = `translate(${shiftX}px, ${shiftY}px)`;
        node.style.width = `${Math.max(step.x / 2, width)}px`;
        node.style.height = `${Math.max(step.y / 2, height)}px`;
      }
      if (mode === "move") {
        // Dragged over another widget, the two trade places (and sizes), which
        // is the only way to rearrange a dashboard with no free space. The
        // other widget moves into the gap straight away, as a preview.
        const under = widgetAt(event.clientX + dx, event.clientY + dy, startBoxes, widget.id, step);
        for (const other of instances.values()) {
          if (other === instance) continue;
          const id = other.widget.id;
          Object.assign(other.widget, id === under ? start : startBoxes.get(id));
          place(other);
        }
        if (under) target = startBoxes.get(under);
        else target = collides(next, widget.id) ? start : next;
      } else {
        const boxes = reflowAround(startBoxes, widget.id, next);
        if (boxes) {
          target = next;
          for (const other of instances.values()) {
            if (other === instance) continue;
            Object.assign(other.widget, boxes.get(other.widget.id));
            place(other);
          }
        }
      }
      placeBox(outline, target);
    },
    () => {
      outline.remove();
      Object.assign(widget, target);
      place(instance);
    }
  );
}

// Portrait: drag a bottom corner to change a widget's height, or the grip to reorder.
function stackGesture(event, instance, mode) {
  const { node, widget } = instance;
  const size = node.getBoundingClientRect();
  const rowHeight = size.height / (widget.portraitRows ?? widget.h);
  let offset = 0;
  let height = size.height;

  trackPointer(
    event,
    node,
    (dx, dy) => {
      if (mode === "move") {
        offset = dy;
        node.style.transform = `translateY(${dy}px)`;
      } else {
        height = clamp(size.height + dy, rowHeight, rowHeight * MAX_PORTRAIT_ROWS);
        node.style.height = `${height}px`;
      }
    },
    () => {
      if (mode === "resize") {
        widget.portraitRows = Math.max(1, Math.round(height / rowHeight));
      } else {
        // Order every widget by where its middle sits, with this one at its dropped position.
        const middles = [...instances.values()].map((other) => {
          const box = other.node.getBoundingClientRect();
          return { other, middle: box.top + box.height / 2 + (other === instance ? offset : 0) };
        });
        middles.sort((a, b) => a.middle - b.middle);
        middles.forEach(({ other }, index) => {
          other.widget.portraitOrder = index;
          place(other);
        });
      }
      place(instance);
    }
  );
}

function startGesture(event, instance, mode) {
  if (!editing) return;
  const stacked = getComputedStyle(grid).display !== "grid";
  // When stacked, only the grip and the corner drag; elsewhere a touch scrolls the page.
  if (stacked && mode === "move" && !event.target.closest(".move-grip")) return;
  event.preventDefault();
  if (stacked) stackGesture(event, instance, mode === "move" ? "move" : "resize");
  else gridGesture(event, instance, mode);
}

function findFreeSpot(width, height) {
  for (let y = 0; y <= ROWS - height; y += 1) {
    for (let x = 0; x <= COLUMNS - width; x += 1) {
      if (!collides({ x, y, w: width, h: height }, null)) return { x, y, w: width, h: height };
    }
  }
  return null;
}

function addWidget(definition) {
  const [width, height] = definition.size;
  // Use the default size if it fits anywhere, otherwise the largest size that does.
  const sizes = [];
  for (let w = width; w >= 1; w -= 1) {
    for (let h = height; h >= 1; h -= 1) sizes.push([w, h]);
  }
  sizes.sort((a, b) => b[0] * b[1] - a[0] * a[1]);
  const spot = sizes.map(([w, h]) => findFreeSpot(w, h)).find(Boolean);
  if (!spot) {
    toast("No room left. Remove or shrink a widget first.");
    return;
  }
  const widget = { id: crypto.randomUUID().slice(0, 8), type: definition.type, ...spot, settings: {} };
  if (tabList().length > 1) widget.tab = tabList()[currentTab].title;
  layout.widgets.push(widget);
  mount(widget);
  scheduleSave();
  toast(`${definition.name} added`);
}

function removeWidget(instance) {
  const { widget } = instance;
  layout.widgets = layout.widgets.filter((other) => other.id !== widget.id);
  unmount(widget.id);
  scheduleSave();
  toast("Widget removed", "Undo", () => {
    if (collides(widget, null)) Object.assign(widget, findFreeSpot(1, 1) ?? {});
    layout.widgets.push(widget);
    mount(widget);
    scheduleSave();
  });
}

function openWidgetPicker() {
  openSheet(
    "Add a widget",
    (content, close) => {
      const palette = element("div", "palette");
      const definitions = [...widgetTypes.values()].sort((a, b) => a.name.localeCompare(b.name));
      for (const definition of definitions) {
        const card = actionButton("", () => {
          close();
          addWidget(definition);
        }, "");
        const text = element("div");
        text.append(element("div", "name", definition.name), element("div", "about", definition.description));
        card.append(text);
        palette.append(card);
      }
      content.append(palette);
    },
    true
  );
}

// ---- Settings forms ----

function optionPairs(options) {
  return options.map((option) => (Array.isArray(option) ? option : [option, String(option)]));
}

function selectInput(pairs, value, commit) {
  const select = element("select");
  for (const [optionValue, label] of pairs) {
    const option = element("option", "", label);
    option.value = optionValue;
    select.append(option);
  }
  select.value = value ?? "";
  select.addEventListener("change", () => commit(select.value));
  return select;
}

function buildInput(field, value, commit, sources) {
  if (field.type === "toggle") {
    const input = element("input");
    input.type = "checkbox";
    input.checked = Boolean(value);
    input.addEventListener("change", () => commit(input.checked));
    return input;
  }
  if (field.type === "select") return selectInput(optionPairs(field.options), value, commit);
  if (field.type === "source") {
    const pairs = sources.filter((source) => source.kind === field.kind).map((source) => [source.name, source.label]);
    return selectInput(pairs, value || pairs[0]?.[0], commit);
  }
  if (field.type === "sources") {
    const chosen = new Set(value ?? []);
    const choices = element("div", "choices");
    for (const source of sources.filter((item) => item.kind === field.kind)) {
      const label = element("label");
      const input = element("input");
      input.type = "checkbox";
      input.checked = chosen.has(source.name);
      input.addEventListener("change", () => {
        if (input.checked) chosen.add(source.name);
        else chosen.delete(source.name);
        commit([...chosen]);
      });
      label.append(input, element("span", "", source.label));
      choices.append(label);
    }
    return choices;
  }
  const input = element(field.type === "textarea" ? "textarea" : "input");
  if (field.type !== "textarea") {
    input.type = { number: "number", datetime: "datetime-local" }[field.type] ?? "text";
  }
  for (const attribute of ["min", "max", "step", "placeholder"]) {
    if (field[attribute] !== undefined) input.setAttribute(attribute, field[attribute]);
  }
  input.value = value ?? "";
  input.addEventListener("change", () =>
    commit(field.type === "number" ? Number(input.value) : input.value)
  );
  return input;
}

function buildField(field, value, commit, sources) {
  const stacked = ["textarea", "sources"].includes(field.type);
  const row = element("label", stacked ? "field stacked" : "field");
  const caption = element("span");
  caption.append(element("div", "", field.label));
  if (field.hint) caption.append(element("div", "hint", field.hint));
  row.append(caption, buildInput(field, value, commit, sources));
  return row;
}

// Move a widget to another tab, into the first gap there that takes it.
function moveToTab(widget, title) {
  const here = currentTab;
  currentTab = tabList().findIndex((tab) => tab.title === title);
  const spot = collides(widget, widget.id) ? findFreeSpot(widget.w, widget.h) : widget;
  currentTab = here;
  if (!spot) return toast(`No room for it on ${title}`);
  Object.assign(widget, { x: spot.x, y: spot.y, tab: title });
  closeSheet();
  applyLayout(layout);
  scheduleSave();
}

async function openSettings(instance) {
  const definition = widgetTypes.get(instance.widget.type);
  if (!definition) return;
  const sources = await loadSources();
  const fields = [
    { key: "title", label: "Title", type: "text", placeholder: definition.title || "None" },
    { key: "showTitle", label: "Show title", type: "toggle", default: true },
    {
      key: "accent",
      label: "Accent color",
      type: "select",
      default: "",
      options: [["", "Default"], ...ACCENTS.map((name) => [name, name[0].toUpperCase() + name.slice(1)])],
    },
    { key: "dress", label: "Tile", type: "select", default: definition.dress ?? "", options: DRESSES },
    ...definition.settings.filter((field) => field.type !== "hidden"),
  ];
  openSheet(`${definition.name} settings`, (content) => {
    if (tabList().length > 1) {
      const options = tabList().map((tab) => [tab.title, tab.title]);
      content.append(buildField({ key: "tab", label: "On tab", type: "select", options }, tabList()[currentTab].title, (title) => moveToTab(instance.widget, title)));
    }
    const values = settingsWithDefaults({ settings: fields }, instance.widget);
    for (const field of fields) {
      const commit = (value) => {
        const widget = layout.widgets.find((other) => other.id === instance.widget.id);
        if (!widget) return;
        widget.settings = { ...widget.settings, [field.key]: value };
        remount(widget);
        scheduleSave();
      };
      content.append(buildField(field, values[field.key], commit, sources));
    }
  });
}

// ---- Dashboard-level settings: rename, create, delete ----

function slugify(text) {
  return text.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

async function createDashboard(title) {
  const name = slugify(title);
  if (!name) return toast("Give the dashboard a name first");
  const existing = await fetch("/api/dashboards").then((response) => response.json());
  if (existing.dashboards.some((dashboard) => dashboard.name === name)) {
    return toast("A dashboard with that name already exists");
  }
  const response = await fetch(`/api/dashboards/${name}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title: title.trim(), widgets: [] }),
  });
  if (!response.ok) return toast("Could not create the dashboard");
  closeSheet();
  setEditing(false);
  window.parent.postMessage({ type: "show", name }, location.origin);
}

async function deleteDashboard() {
  const response = await fetch(boardUrl, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  if (!response.ok) toast("Could not delete the dashboard");
}

// The dashboards of the group in view, in the order they have along the
// display, each with a handle to drag it to another place. Letting go saves
// the order, and every display follows at once. Only this group's dashboards
// change places: the others stay where they are among them. The list comes
// from the display itself, which already holds it, so nothing is waited for.
const ORDER_EDGE_PX = 48;
const ORDER_ANSWER_MS = 400;

function dashboardOrder() {
  const wrap = element("div", "field stacked");
  const list = element("div", "order-list");
  const heading = element("span", "", "Order of the dashboards");
  wrap.append(heading, list);
  let dashboards = [];
  // Every dashboard, as the display has them: the group's are moved within it.
  let all = [];

  const save = async () => {
    const places = all.map((name, at) => (dashboards.some((one) => one.name === name) ? at : -1)).filter((at) => at >= 0);
    const next = [...all];
    places.forEach((at, nth) => (next[at] = dashboards[nth].name));
    all = next;
    const response = await fetch("/api/order", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ order: next }),
    }).catch(() => null);
    if (!response?.ok) toast("Could not save the order");
  };

  const drag = (row, start) => {
    const rows = [...list.children];
    const from = rows.indexOf(row);
    const pitch = rows.length > 1 ? rows[1].offsetTop - rows[0].offsetTop : row.offsetHeight;
    const scroller = byId("sheet-content");
    const startScroll = scroller.scrollTop;
    const handle = start.currentTarget;
    let to = from;
    let pointerY = start.clientY;
    handle.setPointerCapture(start.pointerId);
    row.classList.add("dragging");
    const place = () => {
      const moved = pointerY - start.clientY + scroller.scrollTop - startScroll;
      to = Math.max(0, Math.min(rows.length - 1, Math.round(from + moved / pitch)));
      row.style.transform = `translateY(${moved}px)`;
      rows.forEach((other, at) => {
        if (other === row) return;
        const shift = at > from && at <= to ? -pitch : at < from && at >= to ? pitch : 0;
        other.style.transform = shift ? `translateY(${shift}px)` : "";
      });
    };
    // Held near the top or bottom of a list too long to see whole, it scrolls.
    const creep = setInterval(() => {
      const box = scroller.getBoundingClientRect();
      const before = scroller.scrollTop;
      if (pointerY < box.top + ORDER_EDGE_PX) scroller.scrollTop -= 8;
      if (pointerY > box.bottom - ORDER_EDGE_PX) scroller.scrollTop += 8;
      if (scroller.scrollTop !== before) place();
    }, 16);
    const move = (event) => {
      pointerY = event.clientY;
      place();
    };
    const end = () => {
      clearInterval(creep);
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", end);
      handle.removeEventListener("pointercancel", end);
      if (to !== from) {
        dashboards.splice(to, 0, dashboards.splice(from, 1)[0]);
        save();
      }
      draw();
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", end);
    handle.addEventListener("pointercancel", end);
  };

  const draw = () => {
    list.replaceChildren(
      ...dashboards.map((dashboard) => {
        const row = element("div", dashboard.name === boardName ? "order-row here" : "order-row");
        const handle = element("span", "order-handle");
        handle.append(icon("grip-vertical"));
        handle.addEventListener("pointerdown", (event) => {
          event.preventDefault();
          drag(row, event);
        });
        row.append(handle, element("span", "order-name", dashboard.title));
        if (dashboard.name === boardName) row.append(element("span", "muted aside", "This one"));
        return row;
      })
    );
  };

  const fill = (members, every, group) => {
    dashboards = members;
    all = every;
    heading.textContent = group && group !== "All" ? `Order of the dashboards in ${group}` : "Order of the dashboards";
    draw();
  };
  // Alone in a window, with no display around it, the server is asked.
  const askServer = () =>
    fetch("/api/dashboards")
      .then((response) => response.json())
      .then((reply) => fill(reply.dashboards, reply.dashboards.map((one) => one.name)))
      .catch(() => list.replaceChildren(element("span", "muted", "Could not list the dashboards")));
  if (window.parent === window) askServer();
  else {
    const late = setTimeout(() => {
      window.removeEventListener("message", answered);
      askServer();
    }, ORDER_ANSWER_MS);
    function answered(event) {
      if (event.origin !== location.origin || event.data?.type !== "order") return;
      clearTimeout(late);
      window.removeEventListener("message", answered);
      fill(event.data.members, event.data.all, event.data.group);
    }
    window.addEventListener("message", answered);
    window.parent.postMessage({ type: "order?" }, location.origin);
  }
  return wrap;
}

// ---- Alerts ----
//
// Every dashboard's alerts in one list (see desk_display/alerts.py): what
// each is for, and how loudly it is raised, which is the one thing set here.
// Writing a new one is Clank's work: a person asks him for it in words.
const ALERT_LEVELS = [
  ["off", "Off"],
  ["mark", "Mark"],
  ["banner", "Banner"],
  ["switch", "Switch"],
];
const ALERT_MEANS = [
  ["Mark", "a ring on the dashboard's dot until you look"],
  ["Banner", "a line across the top as well; tap it to go there"],
  ["Switch", "the display goes there by itself when nobody is using it, then comes back"],
];

function clockTime(seconds) {
  return new Date(seconds * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

function openAlerts() {
  openSheet("Alerts", (content) => {
    const send = (path, method, body) =>
      fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) })
        .then((response) => (response.ok ? response.json() : Promise.reject(new Error())))
        .catch(() => toast("Could not change that"));

    const draw = (state) => {
      if (!state?.alerts) return;
      content.replaceChildren();
      const lead = element("div", "field stacked");
      lead.append(element("span", "muted", "Things the dashboards tell you about while the display sits idle. To add one, ask Clank: \"tell me when the disk is nearly full\"."));
      content.append(lead);

      const all = element("div", "field");
      all.append(
        element("span", "", "All alerts"),
        choice([[false, "On"], [true, "Paused"]], state.paused, (paused) => send("/api/alerts", "PUT", { paused }).then(draw))
      );
      content.append(all);

      // This dashboard's own first, then the rest as they come.
      const boards = [...new Set(state.alerts.map((alert) => alert.dashboard))];
      boards.sort((a, b) => (b === boardName) - (a === boardName));
      for (const board of boards) {
        const mine = state.alerts.filter((alert) => alert.dashboard === board);
        const group = element("div", "field stacked");
        group.append(element("span", "alert-board", mine[0].dashboard_title));
        for (const alert of mine) {
          const path = `/api/alerts/${encodeURIComponent(board)}/${encodeURIComponent(alert.id)}`;
          const row = element("div", "alert-row");
          const words = element("div", "alert-words");
          words.append(element("span", "", alert.title));
          if (alert.problem) words.append(element("span", "alert-problem", `Not watching: ${alert.problem}`));
          const buttons = element("div", "alert-buttons");
          let armed = false;
          const remove = actionButton("Remove", () => {
            if (armed) return send(path, "DELETE").then(draw);
            armed = true;
            remove.textContent = "Tap again";
          }, "button quiet");
          buttons.append(
            actionButton("Show me", () => send(`${path}/try`, "POST", { show: true }).then(() => closeSheet()), "button quiet"),
            remove
          );
          row.append(words, choice(ALERT_LEVELS, alert.do, (level) => send(path, "PUT", { do: level }).then(draw)), buttons);
          group.append(row);
        }
        content.append(group);
      }
      if (!state.alerts.length) {
        const none = element("div", "field");
        none.append(element("span", "muted", "No dashboard has an alert yet."));
        content.append(none);
      }

      const means = element("div", "field stacked");
      for (const [level, meaning] of ALERT_MEANS) {
        const line = element("span", "muted");
        line.append(element("strong", "", level), `: ${meaning}`);
        means.append(line);
      }
      content.append(means);

      if (state.recent.length) {
        const lately = element("div", "field stacked");
        lately.append(element("span", "alert-board", "Raised lately"));
        for (const alert of state.recent.slice(0, 8)) {
          lately.append(element("span", "muted", `${clockTime(alert.at)}  ${alert.dashboard_title}: ${alert.text}`));
        }
        content.append(lately);
      }
    };

    fetch("/api/alerts", { cache: "no-store" })
      .then((response) => response.json())
      .then(draw)
      .catch(() => content.replaceChildren(message("Could not list the alerts")));
  });
}

// The tabs as typed: titles with commas between. A title in the same place as
// before is a rename, and takes its widgets with it. A tab that still has
// widgets cannot be dropped.
function renameTabs(text) {
  const titles = [...new Set(text.split(",").map((title) => title.trim()).filter(Boolean))];
  const before = tabList();
  const orphans = layout.widgets.filter((widget) => before.length > 1 && tabOf(widget) >= Math.max(titles.length, 1));
  if (orphans.length) return toast("Move or remove the widgets on a tab before dropping it");
  const places = layout.widgets.map((widget) => tabOf(widget));
  layout.widgets.forEach((widget, at) => {
    if (titles.length > 1) widget.tab = titles[places[at]];
    else delete widget.tab;
  });
  if (titles.length > 1) layout.tabs = titles.map((title, at) => (before[at]?.when || before[at]?.icon ? { ...before[at], title } : title));
  else delete layout.tabs;
  applyLayout(layout);
  scheduleSave();
}

function openBoardSettings() {
  openSheet("Dashboard", (content) => {
    const titleField = { key: "title", label: "Name of this dashboard", type: "text" };
    content.append(
      buildField(titleField, layout.title, (value) => {
        layout.title = value;
        document.title = value || boardName;
        scheduleSave();
      })
    );

    const flavorField = { key: "flavor", label: "Colors", type: "select", options: FLAVORS };
    content.append(
      buildField(flavorField, layout.flavor ?? "mocha", (value) => {
        layout.flavor = value;
        document.documentElement.dataset.flavor = value;
        scheduleSave();
      })
    );

    const creator = element("div", "field");
    const input = element("input", "text-input grow");
    input.type = "text";
    input.placeholder = "New dashboard name";
    creator.append(input, actionButton("Create", () => createDashboard(input.value)));
    content.append(creator);

    content.append(
      buildField(
        { key: "tabs", label: "Tabs", type: "text", placeholder: "None", hint: "Titles with commas between; widgets go on the tab in view" },
        tabList().map((tab) => tab.title).join(", "),
        renameTabs
      )
    );

    content.append(dashboardOrder());

    const remover = element("div", "field");
    remover.append(element("span", "muted", "Deleting moves the file to dashboards/.trash"));
    let armed = false;
    const button = actionButton("Delete this dashboard", () => {
      if (armed) return deleteDashboard();
      armed = true;
      button.textContent = "Tap again to delete";
    }, "button danger");
    remover.append(button);
    content.append(remover);
  });
}

byId("sheet-close").append(lineIcon("close"));

// Pressing and holding anywhere on the dashboard for two seconds turns edit
// mode on. Moving the finger (scrolling, swiping) or lifting it cancels.
let holdTimer = null;
let holdStart = null;

function cancelHold() {
  clearTimeout(holdTimer);
  holdTimer = null;
}

document.addEventListener("pointerdown", (event) => {
  if (editing || maximizedId !== null || !byId("sheet").hidden) return;
  if (event.target.closest("input, textarea, select")) return;
  holdStart = { x: event.clientX, y: event.clientY };
  cancelHold();
  holdTimer = setTimeout(() => {
    holdTimer = null;
    setEditing(true);
    // Letting go after the hold must not also count as a tap on what is
    // underneath, so the click that follows the release is swallowed.
    const swallow = (click) => {
      click.stopPropagation();
      click.preventDefault();
    };
    document.addEventListener("click", swallow, true);
    const release = () => setTimeout(() => document.removeEventListener("click", swallow, true), 350);
    document.addEventListener("pointerup", release, { once: true });
    document.addEventListener("pointercancel", release, { once: true });
  }, HOLD_TO_EDIT_MS);
});
document.addEventListener("pointermove", (event) => {
  if (holdTimer === null) return;
  if (Math.hypot(event.clientX - holdStart.x, event.clientY - holdStart.y) > HOLD_SLOP_PX) cancelHold();
});
for (const type of ["pointerup", "pointercancel", "scroll"]) {
  document.addEventListener(type, cancelHold, true);
}
byId("edit-done").addEventListener("click", () => setEditing(false));
byId("add-widget").addEventListener("click", openWidgetPicker);
byId("board-settings").addEventListener("click", openBoardSettings);
byId("board-alerts").addEventListener("click", openAlerts);

// ---- Start ----

// A display opening loads every dashboard at once, each with every widget's
// script: some fifteen hundred, which is more than a browser will hold at one
// time, and it turned some away unasked, leaving widgets of an unknown type.
// So a dashboard asks for a few at a time, the one in view for more, and one
// that does not come is asked for again.
const SCRIPTS_AT_ONCE = 4;
const SCRIPTS_IN_VIEW = 24;
const SCRIPT_TRIES = 5;
const SCRIPT_RETRY_MS = 350;

function loadScript(url, tries = SCRIPT_TRIES) {
  return new Promise((resolve) => {
    const script = element("script");
    script.src = url;
    script.addEventListener("load", resolve);
    script.addEventListener("error", () => {
      script.remove();
      if (tries <= 1) return resolve();
      setTimeout(() => loadScript(url, tries - 1).then(resolve), SCRIPT_RETRY_MS * (SCRIPT_TRIES - tries + 1) * (0.5 + Math.random()));
    });
    document.head.append(script);
  });
}

async function start() {
  const { scripts } = await fetch("/api/widgets").then((response) => response.json());
  const waiting = [...scripts];
  const load = async () => {
    while (waiting.length) await loadScript(waiting.shift());
  };
  await Promise.all(Array.from({ length: isOnScreen() ? SCRIPTS_IN_VIEW : SCRIPTS_AT_ONCE }, load));
  const next = await fetchLayout();
  // A drawing may ask for one widget filling the screen (?widget=<id>), and
  // for things in it to be pressed first (&tap=2 or &tap=2,0: the third
  // thing that answers a tap, then the first on the page that opens).
  const wanted = new URLSearchParams(location.search);
  if (next.widgets.some((widget) => widget.id === wanted.get("widget"))) maximizedId = wanted.get("widget");
  layout = next;
  // A drawing may also ask for a tab (&tab=Season) and for values (&team=PIT).
  for (const [topic, value] of wanted) if (next.values && topic in next.values) picks.set(topic, value);
  if (wanted.has("tab")) currentTab = Math.max(tabList().findIndex((tab) => tab.title === wanted.get("tab")), 0);
  const asked = next.widgets.find((widget) => widget.id === maximizedId);
  if (asked && tabList().length > 1) currentTab = tabOf(asked);
  applyLayout(next);
  if (!wanted.has("tab") && !maximizedId) followMoment();
  // A drawing of the whole dashboard is checked once it has settled; one of
  // a widget, after whatever was to be pressed has been.
  if (snapshotMs && !maximizedId) setTimeout(inspect, snapshotMs * 0.8);
  // A picture of what a person is looking at is not a rehearsal: nothing is written over it.
  if (snapshotMs && maximizedId && !wanted.has("plain")) rehearse((wanted.get("tap") ?? "").split(",").filter(Boolean).map(Number));
}

// What in a maximised widget answers a tap: on its top page of detail if one
// is open, otherwise in its body.
function tappable(instance) {
  const page = instance.details.at(-1);
  const within = page?.content ?? instance.body;
  const nodes = [...within.querySelectorAll("button, a[href], [role=button]")].filter((node) => node.offsetParent && !node.disabled);
  // Marks on a map are drawn, not built, so they are counted after the rest.
  return page ? nodes : [...nodes, ...instance.kit.mapTaps().map((press) => ({ click: press }))];
}

// ---- Checking a drawing ----
//
// A picture shows what a dashboard looks like; this says what is wrong with
// it that a picture can hide or a reader can miss. It runs when the server
// draws a dashboard for Clank, and what it finds comes back with the picture.
const SMALL_TEXT_PX = 11;
const SMALL_TARGET_PX = 36;
const INSPECTED_NODES = 600;

// What a person has put in that is still in the layout's own file, which is
// shared, when it belongs in the companion file that is not: for the checks
// a drawing makes, so that whoever built the dashboard is told.
async function misplaced() {
  const shared = await fetch(`${boardUrl}?shared=1`, { cache: "no-store" }).then((response) => (response.ok ? response.json() : null)).catch(() => null);
  const own = personalSettings();
  const found = [];
  for (const widget of shared?.widgets ?? []) {
    const filled = (own[widget.id] ?? []).filter((key) => {
      const value = widget.settings?.[key];
      return value !== undefined && value !== null && value !== "" && !(Array.isArray(value) && !value.length);
    });
    if (filled.length) {
      found.push(`Widget '${widget.id}' (${widget.type}) has ${filled.join(", ")} in dashboards/${boardName}.json, which is shared: what a person puts in belongs in dashboards/${boardName}.local.json, under widgets, '${widget.id}'. Move ${filled.length === 1 ? "it" : "them"} there`);
    }
  }
  return found;
}

// A colour as the browser reports it, as [red, green, blue, how solid].
function colourParts(text) {
  const plain = text.match(/rgba?\(([^)]+)\)/);
  if (plain) {
    const parts = plain[1].split(/[ ,/]+/).map(Number);
    return [parts[0], parts[1], parts[2], parts[3] ?? 1];
  }
  const wide = text.match(/color\(srgb ([^)]+)\)/);
  if (!wide) return null;
  const parts = wide[1].split(/[ /]+/).map(Number);
  return [parts[0] * 255, parts[1] * 255, parts[2] * 255, parts[3] ?? 1];
}

function laidOver(top, under) {
  return [0, 1, 2].map((at) => top[at] * top[3] + under[at] * (1 - top[3])).concat(1);
}

function brightness([red, green, blue]) {
  const part = (value) => (value / 255 <= 0.03928 ? value / 255 / 12.92 : ((value / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * part(red) + 0.7152 * part(green) + 0.0722 * part(blue);
}

// How far a node's ink stands out from what is painted behind it, as a
// contrast ratio (1 is none at all); null where that cannot be told, because
// a picture or a fade of colours is behind it.
function standsOut(node) {
  const style = getComputedStyle(node);
  const ink = colourParts(style.color);
  if (!ink || style.webkitTextFillColor !== style.color) return null;
  const layers = [];
  for (let at = node.classList.contains("icon") ? node.parentElement : node; at; at = at.parentElement) {
    const painted = getComputedStyle(at);
    if (painted.backgroundImage !== "none" || Number(painted.opacity) < 0.5) return null;
    const fill = colourParts(painted.backgroundColor);
    if (fill && fill[3] > 0) layers.push(fill);
    if (fill && fill[3] > 0.99) break;
  }
  let behind = colourParts(getComputedStyle(document.documentElement).backgroundColor) ?? [0, 0, 0, 1];
  for (const fill of layers.reverse()) behind = laidOver(fill, behind);
  const [light, dark] = [brightness(laidOver(ink, behind)), brightness(behind)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

// Below this, ink is as good as invisible on what is behind it.
const UNSEEN_CONTRAST = 1.5;

// What makes a dashboard dull or unfinished to look at, though nothing on it
// is broken: said as advice, for whoever is building it to weigh.
const FEW_WIDGETS = 4;
const PICTURES = "canvas, img, video, .g-photo, .kit-map";
const GRAPHICS = `${PICTURES}, .kit-chart, .sparkline, .g-dial, .g-bar-track, .g-columns, .g-days, .g-timeline, svg:not(.line-icon)`;

function plainness() {
  const shown = shownWidgets().filter((widget) => instances.has(widget.id));
  if (maximizedId || shown.length < FEW_WIDGETS) return [];
  const notes = [];
  const named = (widgets) => widgets.slice(0, 5).map((widget) => `'${widget.id}'`).join(", ");
  const bodyOf = (widget) => instances.get(widget.id).body;
  const free = COLUMNS * ROWS - shown.reduce((sum, { w, h }) => sum + w * h, 0);
  if (free > 0) notes.push(`${free} of the grid's 96 cells are empty: stretch a widget into the gap or add one`);
  const wordy = shown.filter((widget) => !bodyOf(widget).querySelector(GRAPHICS) && widget.h > 1);
  if (wordy.length * 2 > shown.length) notes.push(`${wordy.length} of its ${shown.length} widgets are only words (${named(wordy)}): show some of them as a dial, bars, a ring, a timeline or cards`);
  if (!shown.some((widget) => bodyOf(widget).querySelector(PICTURES))) notes.push("there is no photograph, artwork or map anywhere on it");
  const styleOf = (widget) => getComputedStyle(instances.get(widget.id).node);
  const colours = new Set(shown.map((widget) => styleOf(widget).getPropertyValue("--tile-accent").trim() || "none"));
  if (colours.size < 3) notes.push(`its widgets have ${colours.size === 1 ? "one color" : "two colors"} between them: give each its own accent`);
  if (!shown.some((widget) => instances.get(widget.id).node.dataset.dress)) notes.push('every tile is the same plain box: dress one or two (dress: "wash", "solid" or "edge")');
  const areas = shown.map(({ w, h }) => w * h).sort((one, other) => other - one);
  if (areas[0] < 1.4 * areas[Math.floor(areas.length / 2)]) notes.push("nothing leads: no widget is clearly larger than the rest");
  // A tile whose content takes up only a little of it.
  const hollow = shown.filter((widget) => {
    const body = bodyOf(widget);
    const box = body.getBoundingClientRect();
    if (box.height < 120 || body.querySelector(".message")) return false;
    let [top, bottom] = [Infinity, -Infinity];
    for (const node of [...body.querySelectorAll("*")].slice(0, INSPECTED_NODES)) {
      if (node.childElementCount && !node.matches(GRAPHICS)) continue;
      const at = node.getBoundingClientRect();
      if (!at.height || (!node.textContent.trim() && !node.matches(GRAPHICS))) continue;
      top = Math.min(top, at.top);
      bottom = Math.max(bottom, at.bottom);
    }
    return bottom > top && (bottom - top) / box.height < 0.45;
  });
  if (hollow.length) notes.push(`more than half of ${named(hollow)} is empty: make it smaller, or give it more to show`);
  return notes.map((note) => `Design: ${note}`);
}

async function inspect() {
  const findings = await misplaced();
  for (const widget of shownWidgets()) {
    const instance = instances.get(widget.id);
    if (!instance || (maximizedId && widget.id !== maximizedId)) continue;
    const name = `Widget '${widget.id}' (${widget.type})`;
    const body = instance.details.at(-1)?.content ?? instance.body;
    if (!body.childElementCount && !body.textContent.trim()) {
      findings.push(`${name} has drawn nothing: its data has not come, or its script stopped`);
      continue;
    }
    const only = body.children.length === 1 && body.firstElementChild.classList.contains("message");
    if (only) findings.push(`${name} shows only a message: "${body.textContent.trim().slice(0, 160)}"`);
    if (body.scrollWidth - body.clientWidth > 4) findings.push(`${name} is ${body.scrollWidth - body.clientWidth} px wider than its space`);
    const below = body.scrollHeight - body.clientHeight;
    if (!maximizedId && below > 8) {
      findings.push(`${name}: ${Math.round((100 * below) / body.scrollHeight)}% of it is below the bottom of its tile, reached by scrolling`);
    }
    let smallest = Infinity;
    let cut = 0;
    const unseen = new Set();
    for (const node of [...body.querySelectorAll("*")].slice(0, INSPECTED_NODES)) {
      const text = [...node.childNodes].some((child) => child.nodeType === Node.TEXT_NODE && child.textContent.trim());
      if ((!text && !node.classList.contains("icon")) || !node.offsetParent) continue;
      // Words or an icon the colour of what is behind them: the usual way a
      // widget goes wrong in a look it was not drawn in.
      const contrast = standsOut(node);
      if (contrast !== null && contrast < UNSEEN_CONTRAST) unseen.add(`.${[...node.classList].join(".") || node.tagName.toLowerCase()}`);
      if (!text) continue;
      const style = getComputedStyle(node);
      smallest = Math.min(smallest, parseFloat(style.fontSize));
      const clipped = node.scrollWidth - node.clientWidth > 2 && style.overflowX !== "visible";
      if (clipped && style.textOverflow !== "ellipsis") cut += 1;
    }
    if (smallest < SMALL_TEXT_PX) findings.push(`${name} has text as small as ${Math.round(smallest)} px, too small to read across a desk`);
    if (cut) findings.push(`${name} has ${cut} piece${cut === 1 ? "" : "s"} of text cut off at the side with no "…"`);
    if (unseen.size) findings.push(`${name} has words or icons that cannot be seen in the ${document.documentElement.dataset.theme ?? "classic"} look, being nearly the colour of what is behind them: ${[...unseen].slice(0, 4).join(", ")}. Give what is filled its own ink (--on-accent on --accent, --bg on a named colour)`);
    // A chart says in its own node what is wrong with its scales (see the kit).
    for (const graph of body.querySelectorAll(".kit-chart")) {
      if (graph.dataset.problem) findings.push(`${name} has a chart that was not drawn: ${graph.dataset.problem.replace("This chart is not drawn: ", "")}`);
      else if (graph.dataset.scales === "ends" && (maximizedId || instance.details.length)) findings.push(`${name} has a chart with room for its scales and none shown: give it axes: true`);
      else if (graph.dataset.scales === "full" && Number(graph.dataset.marks) < 2) findings.push(`${name} has a chart with fewer than two marks on its time scale: it covers too short a time, or is too narrow`);
    }
    if (maximizedId) {
      const small = tappable(instance).filter((node) => node.getBoundingClientRect).filter((node) => {
        const box = node.getBoundingClientRect();
        return box.width < SMALL_TARGET_PX || box.height < SMALL_TARGET_PX;
      }).length;
      if (small) findings.push(`${name} has ${small} thing${small === 1 ? "" : "s"} to tap smaller than a fingertip (${SMALL_TARGET_PX} px)`);
      if (!tappable(instance).length && !instance.details.length) findings.push(`${name}: nothing on it answers a tap`);
    }
  }
  findings.push(...plainness());
  return fetch(`/api/checks/${encodeURIComponent(boardName)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ findings }),
  }).catch(() => {});
}

// For a drawing: press what was asked for, then say along the bottom how much
// of what is showing answers a tap, so that a widget with nothing behind it
// is caught by whoever reads the picture.
async function rehearse(taps) {
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const step = snapshotMs / (taps.length + 2);
  for (const index of taps) {
    await pause(step);
    tappable(instances.get(maximizedId))[index]?.click();
  }
  await pause(step);
  inspect();
  const count = tappable(instances.get(maximizedId)).length;
  // A page of detail may fairly be the end of the line.
  if (!count && instances.get(maximizedId).details.length) return;
  const words = count ? `${count} thing${count === 1 ? "" : "s"} here answer${count === 1 ? "s" : ""} a tap` : "Nothing here answers a tap";
  document.body.append(element("div", "rehearsal-note", `Drawing only: ${words}.`));
}

window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || !byId("sheet").hidden) return;
  const open = instances.get(maximizedId)?.details ?? [];
  if (open.length) open.at(-1).close();
  else restoreWidget();
});

// ---- Telling the server what is on screen ----
//
// Clank cannot see this device, so while this dashboard is the one in view it
// reports what each widget is showing whenever that changes.

function describeScreen() {
  return {
    title: layout.title,
    code: codeVersion,
    layout_taken_at: layoutTakenAt,
    width: window.innerWidth,
    height: window.innerHeight,
    ...(tabList().length > 1 ? { tab: tabList()[currentTab].title, tabs: tabList().map((tab) => tab.title) } : {}),
    stacked: getComputedStyle(grid).display !== "grid",
    editing,
    maximized: maximizedId,
    // The graphs that fill the screen: what each covers, and what part of it
    // is in view where it has been zoomed.
    ...(graphsInView().length ? { graphs: graphsInView().slice(0, 6).map(({ zoomer }) => ({ name: zoomer.name(), ...zoomer.state() })) } : {}),
    widgets: shownWidgets().map((widget) => {
      const instance = instances.get(widget.id);
      const { x, y, w, h } = widget;
      // A widget marks what is not to be reported (the whole of an email,
      // say) with data-unreported; Clank is told about the rest.
      // With a page of detail open, that page is what the person is reading.
      const page = instance?.details.at(-1);
      const shown = page?.content ?? instance?.body;
      return {
        id: widget.id,
        type: widget.type,
        x,
        y,
        w,
        h,
        heading: instance?.title.hidden ? "" : instance?.title.textContent,
        ...(page ? { detail: page.title } : {}),
        text: wordsIn(shown, SCREEN_REPORT_TEXT),
      };
    }),
  };
}

let lastScreenReport = "";

function reportScreen() {
  if (snapshotMs || !isOnScreen() || document.visibilityState !== "visible") return;
  const report = JSON.stringify(describeScreen());
  if (report === lastScreenReport) return;
  lastScreenReport = report;
  fetch(`/api/screen/${encodeURIComponent(boardName)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: report,
  }).catch(() => {});
}

setInterval(reportScreen, SCREEN_REPORT_MS);
window.addEventListener("click", () => setTimeout(reportScreen, TAP_REPORT_MS), true);
// Soon after loading too, so that Clank learns quickly that a change he made
// has arrived.
setTimeout(reportScreen, FIRST_REPORT_MS);

// What the shell needs to put this dashboard back as it was after loading it
// again for new code: the widget filling the screen and the tab in view.
window.clankBoard = {
  where: () => ({ widget: maximizedId, tab: tabList().length > 1 ? tabList()[currentTab].title : null }),
  // Whether what the dashboard asks of the shell now would be Clank's doing.
  handOn,
  refuseHand,
};

start().catch((error) => grid.replaceChildren(message(error.message)));
