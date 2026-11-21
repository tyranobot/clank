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
const SCREEN_REPORT_TEXT = 400;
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
const FLAVORS = [
  ["mocha", "Mocha (darkest)"],
  ["macchiato", "Macchiato"],
  ["frappe", "Frappé"],
  ["latte", "Latte (light)"],
];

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

// Add a widget type. `definition` has:
//   name, description         shown in the "Add widget" picker
//   accent                    optional colour for the widget's highlights
//   title                     default heading ("" for none)
//   size                      default [columns, rows]
//   settings                  list of { key, label, type, default, ... } fields the
//                             settings sheet builds a form from. Types: text,
//                             textarea, number, toggle, select (options), datetime,
//                             source (kind), sources (kind, pick several) and
//                             hidden (state the widget keeps; no form field).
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
//       expand(title, build)  open a detail sheet; build(content, close)
//       setTitle(text)        change the heading (unless the user set their own)
//       sources(kind)         promise of the configured sources of that kind
//       action(source, name, params)   run a source action on the server
//       toast(text)           show a short message
//       number(key, value, options)   a number that rolls to its new value
//       chart(key, data)      a time chart that updates in place
//       notice()              a brief glow round the widget: something happened
//                             (those three are the kit: see client/kit.js, which
//                             also gives every widget icon() and sparkline())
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
  if (figure !== undefined) row.append(element("span", "figure", figure));
  row.append(element("span", clamp ? "grow clamp" : "grow", main));
  if (aside !== undefined) row.append(element("span", "aside", aside));
  return row;
}

function actionButton(label, onTap, className = "button") {
  const button = element("button", className, label);
  button.type = "button";
  button.addEventListener("click", onTap);
  return button;
}

// Line icons drawn as SVG paths on a 24 x 24 grid.
const ICON_PATHS = {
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
const sourceData = new Map(); // key -> { name, values, entry, at, pending }

function sourceKey(name, values) {
  return `${name}?${new URLSearchParams(values ?? {})}`;
}

// Ask the server, once however many widgets want it. Redraws whoever uses the
// source if what comes back is newer than what was held.
function fetchSource(name, values) {
  const key = sourceKey(name, values);
  const held = sourceData.get(key) ?? { name, values };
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
  if (!held?.entry) return fetchSource(name, values);
  if (Date.now() - held.at > SOURCE_FRESH_MS) fetchSource(name, values).catch(() => {});
  return held.entry;
}

function redrawUsersOf(name) {
  for (const instance of instances.values()) {
    if (!instance.sources.has(name)) continue;
    for (const entry of instance.tasks) {
      if (isOnScreen()) entry.run();
      else entry.missed = true;
    }
  }
}

// The server fetched a source again. If its data changed, fetch it, which
// redraws its users; if not, only the "Refreshed" times need to move on.
function sourceRefreshed({ name, fetched_at: fetchedAt, changed }) {
  for (const held of sourceData.values()) {
    if (held.name !== name || !held.entry) continue;
    if (!changed) {
      held.entry.fetched_at = fetchedAt;
      held.at = Date.now();
    } else if (isOnScreen()) {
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

function openSheet(title, build, wide = false) {
  const content = byId("sheet-content");
  content.replaceChildren();
  byId("sheet-title").textContent = title;
  byId("sheet").classList.toggle("wide", wide);
  byId("sheet").hidden = false;
  build(content, closeSheet);
}

byId("sheet-close").addEventListener("click", closeSheet);
byId("sheet").addEventListener("click", (event) => {
  if (event.target === byId("sheet")) closeSheet();
});

// ---- Saving and loading ----

async function saveLayout() {
  saveTimer = null;
  const response = await fetch(boardUrl, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(layout),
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
}

window.addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  if (event.data?.type === "layout-changed") reloadLayout();
  if (event.data?.type === "source") sourceRefreshed(event.data);
  // Clank asked for a widget to fill the screen, or for none to.
  if (event.data?.type === "maximize" && !editing) {
    if (maximizedId !== null && maximizedId !== event.data.id) restoreWidget();
    if (event.data.id && maximizedId !== event.data.id) maximizeWidget(event.data.id);
  }
});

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
  const text = title || fallback || "";
  instance.title.textContent = text;
  instance.title.hidden = !visible || !text;
}

const stampTime = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const stampDay = new Intl.DateTimeFormat([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

// Show when a widget's data was last fetched. With several sources it is the
// oldest of them, so the time never flatters data that has gone stale.
function showRefreshed(instance) {
  const oldest = new Date(Math.min(...instance.refreshed.values()) * 1000);
  const today = oldest.toDateString() === new Date().toDateString();
  instance.stamp.textContent = `Refreshed ${(today ? stampTime : stampDay).format(oldest)}`;
  instance.stamp.hidden = false;
  markStale(instance);
}

// Data is stale when it is three of its source's refresh periods old (and at
// least this long): the source is failing, or the display has lost the server.
// The widget keeps showing what it has, with a quiet mark that it is old.
const STALE_PERIODS = 3;
const STALE_AT_LEAST_SECONDS = 180;
let refreshPeriods = null; // source name -> its refresh_seconds

async function markStale(instance) {
  refreshPeriods ??= new Map((await loadSources()).map((source) => [source.name, source.refresh_seconds]));
  const now = Date.now() / 1000;
  const stale = [...instance.refreshed].some(
    ([name, fetchedAt]) => now - fetchedAt > Math.max(STALE_PERIODS * (refreshPeriods.get(name) ?? 0), STALE_AT_LEAST_SECONDS)
  );
  instance.node.classList.toggle("stale", stale);
}

setInterval(() => {
  for (const instance of instances.values()) if (instance.refreshed.size) markStale(instance);
}, 30000);

function createContext(instance, definition) {
  const { body } = instance;
  const settings = settingsWithDefaults(definition, instance.widget);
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
        guarded(task)();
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
      Object.assign(settings, patch);
      instance.widget.settings = { ...instance.widget.settings, ...patch };
      instance.signature = signatureOf(instance.widget);
      scheduleSave();
    },
    expand: (title, build, wide = true) => openSheet(title, build, wide),
    setTitle: (text) => showTitle(instance, text),
    sources: (kind) => loadSources().then((sources) => sources.filter((source) => source.kind === kind)),
    action: runSourceAction,
    toast,
    number: instance.kit.number,
    chart: instance.kit.chart,
    notice: instance.kit.notice,
  };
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
    signature: signatureOf(widget),
    // What the kit remembers between drawings: rolling numbers, charts.
    kit: widgetKit(node),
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
  if (accent) node.style.setProperty("--accent", accent);
  node.style.setProperty("--index", layout.widgets.indexOf(widget));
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

// Filling the screen with a widget, and putting it back, redraws it at its new
// size. Where the browser can, the widget grows or shrinks from one to the
// other instead of cutting between them.
function resize(widget, change) {
  const moving = !matchMedia("(prefers-reduced-motion: reduce)").matches && document.startViewTransition;
  if (!moving) return change();
  const name = (id) => instances.get(id)?.node.style.setProperty("view-transition-name", "resizing-widget");
  name(widget.id);
  const transition = document.startViewTransition(() => {
    change();
    name(widget.id);
  });
  transition.finished.finally(() => instances.get(widget.id)?.node.style.removeProperty("view-transition-name"));
}

function maximizeWidget(id) {
  const widget = layout.widgets.find((other) => other.id === id);
  if (!widget) return;
  resize(widget, () => {
    maximizedId = id;
    remount(widget);
  });
}

function restoreWidget() {
  const widget = layout.widgets.find((other) => other.id === maximizedId);
  if (!widget) {
    maximizedId = null;
    return;
  }
  resize(widget, () => {
    maximizedId = null;
    remount(widget);
  });
}

function remount(widget) {
  unmount(widget.id);
  mount(widget);
}

function applyLayout(next) {
  layout = next;
  document.title = layout.title || boardName;
  document.documentElement.dataset.flavor = layout.flavor ?? "mocha";
  const ids = new Set(layout.widgets.map((widget) => widget.id));
  for (const id of [...instances.keys()]) {
    if (!ids.has(id)) unmount(id);
  }
  for (const widget of layout.widgets) {
    widget.settings ??= {};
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
  for (const instance of instances.values()) {
    instance.tasks.filter((entry) => entry.missed).forEach((entry) => entry.run());
  }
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
  return layout.widgets.some(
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
    layout.widgets.map((other) => [other.id, { x: other.x, y: other.y, w: other.w, h: other.h }])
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

async function openSettings(instance) {
  const definition = widgetTypes.get(instance.widget.type);
  if (!definition) return;
  const sources = await loadSources();
  const fields = [
    { key: "title", label: "Title", type: "text", placeholder: definition.title || "None" },
    { key: "showTitle", label: "Show title", type: "toggle", default: true },
    {
      key: "accent",
      label: "Accent colour",
      type: "select",
      default: "",
      options: [["", "Default"], ...ACCENTS.map((name) => [name, name[0].toUpperCase() + name.slice(1)])],
    },
    ...definition.settings.filter((field) => field.type !== "hidden"),
  ];
  openSheet(`${definition.name} settings`, (content) => {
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

    const flavorField = { key: "flavor", label: "Colours", type: "select", options: FLAVORS };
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

// ---- Start ----

function loadScript(url) {
  return new Promise((resolve) => {
    const script = element("script");
    script.src = url;
    script.addEventListener("load", resolve);
    script.addEventListener("error", resolve);
    document.head.append(script);
  });
}

async function start() {
  const { scripts } = await fetch("/api/widgets").then((response) => response.json());
  await Promise.all(scripts.map(loadScript));
  applyLayout(await fetchLayout());
}

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && byId("sheet").hidden) restoreWidget();
});

// ---- Telling the server what is on screen ----
//
// Clank cannot see this device, so while this dashboard is the one in view it
// reports what each widget is showing whenever that changes.

function describeScreen() {
  return {
    title: layout.title,
    width: window.innerWidth,
    height: window.innerHeight,
    stacked: getComputedStyle(grid).display !== "grid",
    editing,
    maximized: maximizedId,
    widgets: layout.widgets.map((widget) => {
      const instance = instances.get(widget.id);
      const { x, y, w, h } = widget;
      const text = (instance?.body.innerText ?? "").replace(/\s+/g, " ").trim();
      return {
        id: widget.id,
        type: widget.type,
        x,
        y,
        w,
        h,
        heading: instance?.title.hidden ? "" : instance?.title.textContent,
        text: text.slice(0, SCREEN_REPORT_TEXT),
      };
    }),
  };
}

let lastScreenReport = "";

setInterval(() => {
  if (snapshotMs || !isOnScreen() || document.visibilityState !== "visible") return;
  const report = JSON.stringify(describeScreen());
  if (report === lastScreenReport) return;
  lastScreenReport = report;
  fetch(`/api/screen/${encodeURIComponent(boardName)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: report,
  }).catch(() => {});
}, SCREEN_REPORT_MS);

start().catch((error) => grid.replaceChildren(message(error.message)));
