// On an iPhone or iPad the page is all there is, and a page can do one thing
// with the device's other apps: go to an address. Each app answers to a
// scheme of its own (nflx://), which opens it with no touch, and to its
// ordinary web address, which opens the app only when a finger taps the link.
// So the scheme is tried first, where one is known to work, and a button
// with the web address is put on screen when the phone has not left.
const ON_PHONE =
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

// What this device can do with its other apps: everything Clank's Android
// app allows, what a phone's page can, or nothing.
function shellKind() {
  if (window.ClankShell) return "android";
  return ON_PHONE ? "phone" : "";
}

// Thin client: keeps one iframe per dashboard in a swipeable strip. A page
// (free-form HTML) is reloaded when its file changes; a layout (widget board)
// is told to re-read its file so it can update in place.

const track = document.getElementById("track");
const dots = document.getElementById("dots");
const dotsLabel = document.getElementById("dots-label");
const status = document.getElementById("status");

const CURRENT_KEY = "desk-display.current";
const GROUP_KEY = "desk-display.group";
const entries = new Map(); // name -> { frame, dot, version, kind }
// Every dashboard, in the order chosen; and those of the group in view, which
// are the ones the strip swipes through.
let allOrder = [];
let order = [];
let current = readCurrent();
// A dashboard a board asked to show before the server had announced it.
let pendingShow = null;

function readCurrent() {
  // Opened from a notification, which names the dashboard it came from.
  const asked = new URLSearchParams(location.search).get("show");
  if (asked) {
    history.replaceState(null, "", location.pathname);
    return asked;
  }
  try {
    return localStorage.getItem(CURRENT_KEY);
  } catch {
    return null;
  }
}

function setCurrent(name) {
  current = name;
  for (const [entryName, entry] of entries) {
    entry.dot.setAttribute("aria-current", String(entryName === name));
  }
  nameHeld();
  markDots();
  alertsLookedAt();
  newsLookedAt();
  earSend({ type: "view", ...currentView() });
  try {
    localStorage.setItem(CURRENT_KEY, name);
  } catch {
    // Storage can be unavailable (private window); the display still works.
  }
}

// Only the dashboard in view and the one on each side of it are kept drawn.
// The rest stay loaded and up to date, but hidden (see "#track iframe.far"),
// so a swipe moves three dashboards and not all of them. A tablet cannot keep
// a dozen drawn and stay smooth.
const NEAR = 1;
let nearest = -1;

function restFarFrames() {
  const index = Math.round(track.scrollLeft / Math.max(track.clientWidth, 1));
  if (index === nearest) return;
  nearest = index;
  order.forEach((name, at) => entries.get(name)?.frame.classList.toggle("far", Math.abs(at - index) > NEAR));
}

function show(name, smooth) {
  const entry = entries.get(name);
  if (!entry) return;
  // Sent to a dashboard outside the group in view (by an alert, a widget or
  // Clank): the display moves to a group that has it.
  if (!order.includes(name)) {
    current = name;
    return chooseGroup(groups.find((group) => group.dashboards.includes(name))?.name ?? ALL);
  }
  track.scrollTo({ left: entry.frame.offsetLeft, behavior: smooth ? "smooth" : "instant" });
  setCurrent(name);
}

function createEntry(name) {
  const frame = document.createElement("iframe");
  const dot = document.createElement("button");
  dot.type = "button";
  dot.addEventListener("click", () => show(name, true));
  const entry = { frame, dot, version: null, kind: null };
  entries.set(name, entry);
  return entry;
}

function updateFrame(entry, dashboard) {
  const name = encodeURIComponent(dashboard.name);
  if (dashboard.kind === "layout") {
    if (entry.kind !== "layout") entry.frame.src = `/board?name=${name}${askedTheme ? `&theme=${askedTheme}` : ""}`;
    else entry.frame.contentWindow?.postMessage({ type: "layout-changed" }, location.origin);
  } else {
    entry.frame.src = `/dashboards/${name}?v=${dashboard.version}`;
  }
  entry.kind = dashboard.kind;
  entry.version = dashboard.version;
}

function applyDashboards(dashboards, given) {
  const names = dashboards.map((dashboard) => dashboard.name);
  for (const [name, entry] of entries) {
    if (!names.includes(name)) {
      entry.frame.remove();
      entry.dot.remove();
      entries.delete(name);
    }
  }
  for (const dashboard of dashboards) {
    const entry = entries.get(dashboard.name) ?? createEntry(dashboard.name);
    entry.frame.title = dashboard.title;
    entry.dot.setAttribute("aria-label", dashboard.title);
    if (entry.version !== dashboard.version || entry.kind !== dashboard.kind) {
      updateFrame(entry, dashboard);
    }
  }
  // Moving an iframe in the DOM reloads it, so a frame is added once and
  // never moved: its place along the strip is set in the stylesheet's terms.
  if (names.join("/") !== allOrder.join("/")) {
    names.forEach((name, at) => {
      const entry = entries.get(name);
      if (!entry.frame.isConnected) {
        track.appendChild(entry.frame);
        dots.appendChild(entry.dot);
      }
      entry.frame.style.order = at;
      entry.dot.style.order = at;
    });
    allOrder = names;
  }
  if (pendingShow && entries.has(pendingShow)) {
    current = pendingShow;
    pendingShow = null;
  }
  applyGroup();
  loadGroups(given);
}

// ---- Groups of dashboards ----
//
// The dashboards are sorted into groups (client/groups.json), and the strip
// holds one group at a time, picked with the button at the left of the dock.
// "All" holds every dashboard. Dashboards outside the group stay loaded but
// are not drawn at all, which also spares the tablet.

const ALL = "All";
const groupButton = document.getElementById("groups");
const groupName = document.getElementById("groups-name");
const groupSheet = document.getElementById("group-sheet");
let groups = [];
let groupsText = "";
let group = readGroup();

function readGroup() {
  try {
    return localStorage.getItem(GROUP_KEY) ?? ALL;
  } catch {
    return ALL;
  }
}

// ---- Groups locked with a PIN ----
//
// A group can be locked from Arrange groups by entering the PIN, which a
// person sets in config.local.toml. The server checks it (see
// desk_display/locks.py) and from then on sends this display nothing
// of the group's dashboards, which are in no other group and not in All,
// until the PIN is entered here. The group then stays open on this display
// while it is being touched: it locks again on going to another group, after
// LOCK_AFTER_MS without a touch, and when the server restarts. Every display
// has to enter the PIN for itself. Clank is let in only by a passphrase said
// to him, which the server listens for.

const LOCK_AFTER_MS = 5 * 60000;
const KEEP_EVERY_MS = 60000;
const PIN_DIGITS = 4;
// An earlier lock kept a PIN in this display's own storage; it is not used.
try {
  localStorage.removeItem("desk-display.locks");
} catch {
  // Storage can be unavailable; there is then nothing to remove.
}
let keptAt = 0;

// A group that is locked and not open on this display.
function isLocked(name) {
  const found = groups.find((entry) => entry.name === name);
  return Boolean(found?.locked && !found.open);
}

function openGroups() {
  return groups.filter((entry) => entry.locked && entry.open);
}

function lockRequest(path, method, body = {}) {
  return fetch(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

// Take the server's word for what this display may now see.
async function readDashboards() {
  try {
    const found = await (await fetch("/api/dashboards", { cache: "no-store" })).json();
    applyDashboards(found.dashboards, found.groups);
  } catch {
    // The server sends the same over its connection in a moment.
  }
}

// Lock again what this display has open.
async function relock() {
  if (!openGroups().length) return;
  try {
    await lockRequest("/api/locks/close", "POST");
  } catch {
    // The server locks it by itself once it has gone untouched long enough.
  }
  await readDashboards();
}

// An open group stays open while the display is in use: the server is told
// of touches, at most once every KEEP_EVERY_MS.
function keepOpen() {
  if (!openGroups().length || Date.now() - keptAt < KEEP_EVERY_MS) return;
  keptAt = Date.now();
  lockRequest("/api/locks/keep", "POST").catch(() => {});
}

setInterval(() => {
  if (openGroups().length && Date.now() - lastTouch > LOCK_AFTER_MS) relock();
}, 15000);

// The keypad. `title` above the dots; `onDone` is given the four digits the
// moment the fourth is typed, and what it needs to answer with.
function pinPad(title, hint, onDone) {
  document.getElementById("pin-pad")?.remove();
  const pad = shellElement("div", "pin-pad");
  pad.id = "pin-pad";
  const box = shellElement("div", "pin-box");
  const heading = shellElement("div", "pin-title", title);
  const note = shellElement("div", "pin-hint", hint ?? "");
  const dotsRow = shellElement("div", "pin-dots");
  let digits = "";
  let waiting = false;
  const drawDots = () => {
    dotsRow.replaceChildren(...Array.from({ length: PIN_DIGITS }, (_, at) => shellElement("span", at < digits.length ? "pin-dot on" : "pin-dot")));
  };
  function close() {
    pad.remove();
  }
  const answer = {
    close,
    say: (words) => (note.textContent = words),
    title: (words) => (heading.textContent = words),
  };
  const keys = shellElement("div", "pin-keys");
  const press = async (key) => {
    if (waiting) return;
    if (key === "cancel") return close();
    if (key === "back") digits = digits.slice(0, -1);
    else if (digits.length < PIN_DIGITS) digits += key;
    drawDots();
    if (digits.length < PIN_DIGITS) return;
    const typed = digits;
    waiting = true;
    try {
      await onDone(typed, answer);
    } finally {
      waiting = false;
      digits = "";
      drawDots();
    }
  };
  for (const key of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "cancel", "0", "back"]) {
    const button = shellElement("button", `pin-key${key.length > 1 ? " word" : ""}`, key === "back" ? "Delete" : key === "cancel" ? "Cancel" : key);
    button.type = "button";
    button.addEventListener("click", () => press(key));
    keys.append(button);
  }
  pad.addEventListener("pointerdown", (event) => {
    if (event.target === pad) close();
  });
  drawDots();
  box.append(heading, note, dotsRow, keys);
  pad.append(box);
  document.body.append(pad);
}

const lockPath = (name) => `/api/locks/${encodeURIComponent(name)}`;

// Ask for a locked group's PIN and have the server open the group on this
// display, then go on. A group that is not locked, or is open, goes straight on.
function askPin(name, then) {
  if (!isLocked(name)) return then();
  pinPad(`${name} is locked`, "Enter the PIN", async (typed, pad) => {
    let reply;
    let found = {};
    try {
      reply = await lockRequest(`${lockPath(name)}/open`, "POST", { pin: typed });
      found = await reply.json();
    } catch {
      return pad.say("The server did not answer");
    }
    if (!reply.ok) return pad.say(found.error ?? "That did not work");
    pad.close();
    lastTouch = Date.now();
    keptAt = Date.now();
    applyDashboards(found.dashboards, found.groups);
    then();
  });
}

// Lock a group: the PIN is asked for, so that only someone who could open
// the group again can lock it.
function lockGroup(name) {
  pinPad(`Lock ${name}`, "Enter the PIN", async (typed, pad) => {
    let reply;
    let found = {};
    try {
      reply = await lockRequest(lockPath(name), "PUT", { pin: typed });
      found = await reply.json();
    } catch {
      return pad.say("The server did not answer");
    }
    if (!reply.ok) return pad.say(found.error ?? "The group could not be locked");
    pad.close();
    await readDashboards();
    showNotice(`${name} is locked. Its dashboards are hidden until the PIN is entered.`);
  });
}

// Take the lock off a group that is open here; its dashboards stay in it.
async function unlockForGood(name) {
  try {
    const reply = await lockRequest(lockPath(name), "DELETE");
    if (!reply.ok) throw new Error((await reply.json()).error);
  } catch (error) {
    showNotice(error instanceof TypeError || !error.message ? "The lock could not be removed." : error.message);
    return false;
  }
  await readDashboards();
  return true;
}

// The groups come with the list of dashboards once a person has arranged
// them (the server keeps them in dashboards/.groups.json); until then, from
// the starting set in client/groups.json.
async function loadGroups(given) {
  try {
    let found = given;
    if (!Array.isArray(found)) {
      const reply = await fetch("/client/groups.json", { cache: "no-store" });
      found = (await reply.json()).groups;
    }
    const text = JSON.stringify(found ?? []);
    if (text === groupsText) return;
    groupsText = text;
    groups = (Array.isArray(found) ? found : [])
      .filter((entry) => typeof entry?.name === "string" && Array.isArray(entry.dashboards))
      .map((entry) => ({
        name: entry.name,
        dashboards: entry.dashboards.filter((name) => typeof name === "string"),
        locked: entry.locked === true,
        open: entry.open === true,
      }));
  } catch {
    groups = [];
  }
  applyGroup();
  if (!groupSheet.hidden) drawGroupSheet();
}

// The dashboards a group names, in the strip's order, even if none.
function exactMembers(name) {
  const found = groups.find((entry) => entry.name === name);
  return found ? allOrder.filter((dashboard) => found.dashboards.includes(dashboard)) : [];
}

function membersOf(name) {
  const found = groups.find((entry) => entry.name === name);
  const members = found ? allOrder.filter((dashboard) => found.dashboards.includes(dashboard)) : [];
  // An empty group shows everything, but a locked one only ever what it holds.
  return members.length || found?.locked ? members : allOrder;
}

// Show the group in view: its dashboards along the strip and its dots, and
// nothing else.
function applyGroup() {
  // A group that has since been taken out of the file: back to all of them.
  if (group !== ALL && groupsText && !groups.some((entry) => entry.name === group)) group = ALL;
  // A locked group is never in view without its PIN.
  if (isLocked(group)) group = ALL;
  // An open group with nothing in it yet: there is nothing to swipe through.
  if (group !== ALL && !membersOf(group).length) group = ALL;
  const members = group === ALL ? allOrder : membersOf(group);
  for (const [name, entry] of entries) {
    const out = !members.includes(name);
    entry.frame.classList.toggle("out", out);
    entry.dot.classList.toggle("out", out);
  }
  order = members;
  groupButton.hidden = !groups.length;
  groupName.textContent = group;
  fitDots();
  if (!order.length) return;
  show(order.includes(current) ? current : order[0], false);
  // The list may have changed without the view moving.
  nearest = -1;
  restFarFrames();
  markDots();
}

function chooseGroup(name) {
  if (isLocked(name)) return askPin(name, () => chooseGroup(name));
  // Leaving a group that was opened with its PIN locks it again.
  if (openGroups().some((entry) => entry.name !== name)) relock();
  group = name;
  try {
    localStorage.setItem(GROUP_KEY, name);
  } catch {
    // The choice then lasts until the display reloads.
  }
  closeGroupSheet();
  applyGroup();
}

// The overview: the display zooms out to a card for each group, naming its
// dashboards. A tap on a card goes into that group.
function shellElement(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

// Arranging: a list of every dashboard, each with a button for every group,
// lit where it belongs; a tap puts it in or takes it out. Groups are added
// and taken away along the top. Each change is saved at once, for every
// display, and only Done (or the groups button) leaves.
let arranging = false;
const titleOf = (dashboard) => entries.get(dashboard)?.frame.title ?? dashboard;

async function saveGroups(next) {
  const before = groups;
  groups = next;
  groupsText = JSON.stringify(next);
  applyGroup();
  drawGroupSheet();
  try {
    const reply = await fetch("/api/groups", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ groups: next }) });
    if (!reply.ok) throw new Error(reply.status === 404 || reply.status === 405 ? "Tap Restart to apply changes first; then groups can be saved." : "The groups could not be saved.");
    // The server's word on it: what went into a locked group has left the others.
    loadGroups((await reply.json()).groups);
  } catch (error) {
    groups = before;
    groupsText = JSON.stringify(before);
    applyGroup();
    drawGroupSheet();
    showNotice(error instanceof TypeError ? "The groups could not be saved." : error.message);
  }
}

function withDashboard(name, dashboard, wanted) {
  return groups.map((entry) => {
    if (entry.name !== name) return entry;
    const others = entry.dashboards.filter((member) => member !== dashboard);
    return { ...entry, dashboards: wanted ? [...others, dashboard] : others };
  });
}

function newGroupForm() {
  const form = shellElement("form", "group-new");
  const field = shellElement("input");
  field.type = "text";
  field.maxLength = 40;
  field.placeholder = "New group";
  field.setAttribute("aria-label", "Name of a new group");
  const add = shellElement("button", "group-arrange on", "Add group");
  add.type = "submit";
  form.append(field, add);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const name = field.value.trim();
    if (!name || name === ALL || groups.some((entry) => entry.name === name)) return;
    saveGroups([...groups, { name, dashboards: [] }]);
  });
  return form;
}

// ---- The look the display wears ----
//
// Every display wears the same look, kept by the server and written on each
// page as it is served (data-theme on <html>; none for the first look). It
// is picked here, in the overview, and the server tells every display.
const THEMES = [
  { name: "classic", title: "Classic", about: "Soft dark tiles, in each dashboard's own colors" },
  { name: "tonal", title: "Tonal", about: "Big round shapes, lime on deep blue-green" },
  { name: "hardware", title: "Hardware", about: "A gray device with pale LCD windows and keys" },
  { name: "glance", title: "Glance", about: "No boxes: thin type on black" },
  { name: "pixel", title: "Pixel", about: "An old handheld, outlined and square" },
  { name: "noir", title: "Noir", about: "Near-black and smoke, lit by one amber lamp" },
  { name: "broadsheet", title: "Broadsheet", about: "Newsprint, black serif type and one red" },
  { name: "blueprint", title: "Blueprint", about: "White line on squared blue paper" },
  { name: "tron", title: "Tron", about: "Black glass edged with cold light" },
  { name: "deco", title: "Deco", about: "Dark green lacquer inlaid with brass" },
  { name: "blocks", title: "Blocks", about: "Flat color edge to edge, heavy black type" },
  { name: "departures", title: "Departures", about: "An airport board under yellow signs" },
];
// A drawing made to look at one look (?theme= in the address) keeps it,
// whatever the displays wear, and hands it on to its dashboards.
const askedTheme = THEMES.find((theme) => theme.name === new URLSearchParams(location.search).get("theme"))?.name ?? null;
let theming = false;

function themeWorn() {
  return document.documentElement.dataset.theme ?? "classic";
}

// The colour the browser paints round the page (a phone's status bar).
function paintSurround() {
  const colour = getComputedStyle(document.documentElement).getPropertyValue("--bg").trim();
  if (colour) document.querySelector('meta[name="theme-color"]')?.setAttribute("content", colour);
}
paintSurround();

// Change to the look the server names: this page at once, and each
// dashboard as it loads again, served in the new look.
function wearTheme(name) {
  if (askedTheme || !THEMES.some((theme) => theme.name === name) || name === themeWorn()) return;
  if (name === "classic") delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = name;
  paintSurround();
  reloadBoards(Date.now());
  if (theming && !groupSheet.hidden) drawGroupSheet();
}

async function pickTheme(name) {
  try {
    const reply = await fetch("/api/theme", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ theme: name }) });
    if (!reply.ok) throw new Error(reply.status === 404 || reply.status === 405 ? "Tap Restart to apply changes first; then the theme can be changed." : "The theme could not be changed.");
    wearTheme((await reply.json()).theme);
  } catch (error) {
    showNotice(error instanceof TypeError ? "The theme could not be changed." : error.message);
  }
}

function setTheming(on) {
  theming = on;
  groupSheet.classList.remove("dense", "denser");
  groupSheet.classList.toggle("theming", on);
  drawGroupSheet();
}

// The looks to choose from: each a small picture of itself, in its own
// colours and lettering, over its name.
function drawTheming() {
  const bar = shellElement("div", "group-bar");
  const done = shellElement("button", "group-arrange on", "Done");
  done.type = "button";
  done.addEventListener("click", () => setTheming(false));
  bar.append(shellElement("span", "group-arrange-title", "Theme"), shellElement("span", "group-hint", "Every display changes together."), done);
  const cards = THEMES.map((theme) => {
    const card = shellElement("button", "theme-card");
    card.type = "button";
    card.setAttribute("aria-current", String(theme.name === themeWorn()));
    const swatch = shellElement("span", "theme-swatch");
    swatch.dataset.theme = theme.name;
    const tall = shellElement("span", "theme-tile theme-tile-tall");
    tall.append(shellElement("span", "theme-number", "12"));
    const small = shellElement("span", "theme-tile");
    small.append(shellElement("span", "theme-title"), shellElement("span", "theme-line"), shellElement("span", "theme-line"));
    const strip = shellElement("span", "theme-strip");
    strip.append(shellElement("span", "theme-dot on"), shellElement("span", "theme-dot"), shellElement("span", "theme-dot"), shellElement("span", "theme-talk"));
    swatch.append(tall, small, strip);
    card.append(swatch, shellElement("span", "theme-name", theme.title), shellElement("span", "group-hint", theme.about));
    card.addEventListener("click", () => pickTheme(theme.name));
    return card;
  });
  groupSheet.replaceChildren(bar, ...cards);
}

// ---- What Clank thinks with ----
//
// Claude Code, or a model at an endpoint a person has listed in
// config.local.toml. Kept by the server, for every display; one that does
// not answer when it is tried is not changed to.
let minding = false;
let brain = null;
let brains = [];
// The one being tried, while the server waits for its answer.
let brainAsked = null;

function redrawMinding() {
  if (minding && !groupSheet.hidden) drawGroupSheet();
}

async function pickBrain(name) {
  if (brainAsked || name === brain) return;
  brainAsked = name;
  redrawMinding();
  try {
    const reply = await fetch("/api/brain", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ brain: name }) });
    const said = await reply.json().catch(() => ({}));
    if (!reply.ok) throw new Error(said.error ?? "The model could not be changed.");
    takeBrain(said);
  } catch (error) {
    showNotice(error instanceof TypeError ? "The model could not be changed." : error.message);
  } finally {
    brainAsked = null;
    redrawMinding();
  }
}

// What the server says of it: at the start, and when any display changes it.
function takeBrain(said) {
  if (!Array.isArray(said.brains)) return;
  const changed = said.brain !== brain || JSON.stringify(said.brains) !== JSON.stringify(brains);
  brain = said.brain;
  brains = said.brains;
  if (changed) redrawMinding();
}

function setMinding(on) {
  minding = on;
  groupSheet.classList.remove("dense", "denser");
  groupSheet.classList.toggle("minding", on);
  drawGroupSheet();
}

function drawMinding() {
  const bar = shellElement("div", "group-bar");
  const done = shellElement("button", "group-arrange on", "Done");
  done.type = "button";
  done.addEventListener("click", () => setMinding(false));
  const hint = brains.length < 2 ? "To add another, list its endpoint and model in config.local.toml, then restart." : "What Clank thinks with. Whoever runs it sees what he is asked and what he reads.";
  bar.append(shellElement("span", "group-arrange-title", "Model"), shellElement("span", "group-hint", hint), done);
  const cards = brains.map((one) => {
    const card = shellElement("button", "theme-card brain-card");
    card.type = "button";
    card.setAttribute("aria-current", String(one.name === brain));
    card.disabled = brainAsked !== null;
    const state = one.name === brainAsked ? "Checking that it answers" : one.name === brain ? "In use" : "Tap to use";
    card.append(shellElement("span", "theme-name", one.title), shellElement("span", "group-hint", one.about), shellElement("span", "brain-state", state));
    card.addEventListener("click", () => pickBrain(one.name));
    return card;
  });
  groupSheet.replaceChildren(bar, ...cards);
}

// ---- Clank's free time ----
//
// Whether he goes off by himself now and then, and how often; kept by the
// server, for every display (desk_display/own_time.py). What he left and
// nobody has looked at marks his button and the dashboard's dot, quietly:
// nothing is said, and nothing opens.
let freeing = false;
let freeTime = null;
const FREE_TIMES = [
  { mode: "off", title: "Off", about: "He does nothing unless you ask him." },
  { mode: "quiet", title: "Quiet", about: "Every few days he looks into something and leaves what he finds on his own page." },
  { mode: "lively", title: "Lively", about: "Something most days, and about once a week a whole dashboard, yours to keep or bin." },
];
// A look this long at a dashboard counts as having seen what is new on it.
const NEWS_LOOK_MS = 4000;
let newsTimer = null;

async function askFreeTime(action, params) {
  try {
    const reply = await fetch(`/api/data/own_time/actions/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(params) });
    const said = await reply.json().catch(() => ({}));
    if (!reply.ok) throw new Error(said.error ?? "That did not work.");
    takeFreeTime(said);
  } catch (error) {
    if (action !== "seen") showNotice(error instanceof TypeError ? "That did not work." : error.message);
  }
}

function takeFreeTime(said) {
  freeTime = said;
  document.body.toggleAttribute("data-news", said.news.length > 0);
  markDots();
  newsLookedAt();
  if (freeing && !groupSheet.hidden) drawGroupSheet();
}

const hasNews = (name) => Boolean(freeTime?.news.includes(name));

// Somebody has the dashboard with the new thing in front of them: after a
// moment it is not new any more, on any display.
function newsLookedAt() {
  clearTimeout(newsTimer);
  newsTimer = null;
  if (!hasNews(current)) return;
  newsTimer = setTimeout(() => {
    newsTimer = null;
    const looking = document.visibilityState === "visible" && Date.now() - lastTouch < IDLE_AFTER_MS;
    if (looking && hasNews(current)) askFreeTime("seen", { dashboard: current });
  }, NEWS_LOOK_MS);
}
document.addEventListener("visibilitychange", newsLookedAt);

function setFreeing(on) {
  freeing = on;
  groupSheet.classList.remove("dense", "denser");
  groupSheet.classList.toggle("minding", on);
  drawGroupSheet();
}

function drawFreeing() {
  const bar = shellElement("div", "group-bar");
  const done = shellElement("button", "group-arrange on", "Done");
  done.type = "button";
  done.addEventListener("click", () => setFreeing(false));
  bar.append(shellElement("span", "group-arrange-title", "Free time"), shellElement("span", "group-hint", "What Clank gets up to when nobody needs him. He never speaks up about it: his button glows."), done);
  const cards = FREE_TIMES.map(({ mode, title, about }) => {
    const card = shellElement("button", "theme-card brain-card");
    card.type = "button";
    card.setAttribute("aria-current", String(freeTime?.mode === mode));
    card.append(shellElement("span", "theme-name", title), shellElement("span", "group-hint", about), shellElement("span", "brain-state", freeTime?.mode === mode ? "In use" : "Tap to use"));
    card.addEventListener("click", () => askFreeTime("set", { mode }));
    return card;
  });
  const foot = shellElement("div", "free-foot");
  const button = (words, does, off = false) => {
    const made = shellElement("button", "group-arrange", words);
    made.type = "button";
    made.disabled = off;
    made.addEventListener("click", does);
    foot.append(made);
  };
  if (freeTime && freeTime.mode !== "off") {
    const out = Boolean(freeTime.running);
    button(out ? "He's out exploring" : "Go explore now", () => askFreeTime("explore", { what: "find" }), out);
    if (freeTime.mode === "lively") button("Make a dashboard now", () => askFreeTime("explore", { what: "dashboard" }), out);
  }
  if (entries.has("clank")) {
    button("Go to his page", () => {
      closeGroupSheet();
      show("clank", true);
    });
  }
  foot.append(shellElement("p", "group-hint", "He uses only the public web and the subjects you two have talked about, which his page lists for you to strike out. He cannot reach your files, email, calendar or other apps then. Each outing uses some of the model you picked under Model."));
  groupSheet.replaceChildren(bar, ...cards, foot);
}

function setArranging(on) {
  arranging = on;
  groupSheet.classList.remove("dense", "denser");
  groupSheet.classList.toggle("arranging", on);
  drawGroupSheet();
}

// The list for arranging: the groups along the top, each with a way to take
// it away, and a field for a new one; then every dashboard with its groups.
function drawArranging() {
  const bar = shellElement("div", "group-bar");
  const done = shellElement("button", "group-arrange on", "Done");
  done.type = "button";
  done.addEventListener("click", () => setArranging(false));
  bar.append(shellElement("span", "group-arrange-title", "Arrange groups"), shellElement("span", "group-hint", "Tap a group beside a dashboard to put it in or take it out."), done);

  const head = shellElement("div", "group-edit-groups");
  const pillButton = (label, className, onTap) => {
    const button = shellElement("button", className, label);
    button.type = "button";
    button.addEventListener("click", onTap);
    return button;
  };
  for (const entry of groups) {
    const pill = shellElement("span", "group-edit-group");
    if (isLocked(entry.name)) {
      // Nothing about a locked group can be changed until it is opened.
      pill.append(shellElement("span", "", `${entry.name} (locked)`), pillButton("Unlock", "group-pin", () => askPin(entry.name, () => drawGroupSheet())));
      head.append(pill);
      continue;
    }
    const remove = pillButton("Remove", "group-remove", async () => {
      if (entry.locked && !(await unlockForGood(entry.name))) return;
      saveGroups(groups.filter((other) => other.name !== entry.name));
    });
    remove.setAttribute("aria-label", `Remove the group ${entry.name}`);
    pill.append(shellElement("span", "", `${entry.name} (${exactMembers(entry.name).length})`));
    if (entry.locked) pill.append(pillButton("Remove lock", "group-pin", () => unlockForGood(entry.name)));
    else pill.append(pillButton("Lock", "group-pin", () => lockGroup(entry.name)));
    pill.append(remove);
    head.append(pill);
  }
  head.append(newGroupForm());

  const rows = shellElement("div", "group-rows");
  const unlocked = openGroups().map((entry) => entry.name);
  if (unlocked.length) rows.append(shellElement("div", "group-hint", `${unlocked.join(", ")} is open. A dashboard put in it leaves every other group and is hidden until the PIN is entered; take it out to bring it back.`));
  // What a locked group holds is not known here until it is opened, so it
  // cannot be seen or moved.
  for (const dashboard of allOrder) {
    const row = shellElement("div", "group-row");
    row.append(shellElement("span", "group-row-name", titleOf(dashboard)));
    const options = shellElement("span", "group-row-options");
    for (const entry of groups.filter((other) => !isLocked(other.name))) {
      const has = entry.dashboards.includes(dashboard);
      const option = shellElement("button", has ? "group-option on" : "group-option", entry.locked ? `${entry.name} (locked group)` : entry.name);
      option.type = "button";
      option.setAttribute("aria-pressed", String(has));
      option.addEventListener("click", () => saveGroups(withDashboard(entry.name, dashboard, !has)));
      options.append(option);
    }
    if (!groups.length) options.append(shellElement("span", "group-hint", "Add a group first"));
    row.append(options);
    rows.append(row);
  }
  groupSheet.replaceChildren(bar, head, rows);
}

// ---- What Clank remembers ----
//
// His memory is a list of lines he is shown as each conversation begins. Here
// a person can read it, put a line right, add one or have one forgotten.
let recalling = false;
let remembered = null;
// The line open for changing, and whether its Forget has been tapped once.
let recallOpen = null;

function setRecalling(on) {
  recalling = on;
  recallOpen = null;
  groupSheet.classList.remove("dense", "denser");
  groupSheet.classList.toggle("recalling", on);
  drawGroupSheet();
  if (on) readMemory("GET");
}

async function readMemory(method, body) {
  try {
    const ask = body ? { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : { method };
    const reply = await fetch("/api/memory", ask);
    const said = await reply.json().catch(() => ({}));
    if (!reply.ok) throw new Error(said.error ?? "His memory could not be read.");
    remembered = said.lines;
    recallOpen = null;
    if (recalling && !groupSheet.hidden) drawGroupSheet();
    return true;
  } catch (error) {
    showNotice(error instanceof TypeError ? "His memory could not be read." : error.message);
    return false;
  }
}

function memoryButton(className, text, act) {
  const button = shellElement("button", className, text);
  button.type = "button";
  button.addEventListener("click", act);
  return button;
}

// A line open for changing: its words in a box, and what may be done.
function memoryEditor(line) {
  const box = shellElement("form", "memory-line open");
  const field = shellElement("textarea", "memory-field");
  field.value = line;
  field.maxLength = 1500;
  field.setAttribute("aria-label", "What he remembers");
  const fit = () => {
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + 2}px`;
  };
  field.addEventListener("input", fit);
  requestAnimationFrame(() => {
    fit();
    field.focus();
  });
  const row = shellElement("div", "memory-doing");
  const save = shellElement("button", "group-arrange on", "Save");
  save.type = "submit";
  // A thing forgotten is gone, so it takes two taps.
  const forget = memoryButton("group-arrange memory-forget", "Forget", () => {
    if (forget.dataset.sure) return readMemory("DELETE", { was: line });
    forget.dataset.sure = "1";
    forget.textContent = "Tap again to forget it";
  });
  row.append(save, memoryButton("group-arrange", "Cancel", () => {
    recallOpen = null;
    drawGroupSheet();
  }), forget);
  box.append(field, row);
  box.addEventListener("submit", (event) => {
    event.preventDefault();
    const words = field.value.trim();
    if (words && words !== line) readMemory("PUT", { was: line, line: words });
    else {
      recallOpen = null;
      drawGroupSheet();
    }
  });
  return box;
}

function drawRecalling() {
  const bar = shellElement("div", "group-bar");
  bar.append(shellElement("span", "group-arrange-title", "Memory"), shellElement("span", "group-hint", "What Clank keeps from one conversation to the next. Tap a line to change it."), memoryButton("group-arrange on", "Done", () => setRecalling(false)));
  const list = shellElement("div", "memory-list");
  const add = shellElement("form", "memory-add");
  const field = shellElement("input", "memory-field");
  field.type = "text";
  field.maxLength = 1500;
  field.placeholder = "Something for him to remember";
  field.setAttribute("aria-label", field.placeholder);
  const button = shellElement("button", "group-arrange", "Remember");
  button.type = "submit";
  add.append(field, button);
  add.addEventListener("submit", (event) => {
    event.preventDefault();
    if (field.value.trim()) readMemory("POST", { line: field.value.trim() });
  });
  list.append(add);
  if (remembered && !remembered.length) list.append(shellElement("p", "group-hint", "Nothing yet. Tell him something worth knowing, or write it here."));
  // The newest is at the foot of the file, and is what a person looks for.
  for (const line of [...(remembered ?? [])].reverse()) {
    if (line === recallOpen) list.append(memoryEditor(line));
    else {
      const row = memoryButton("memory-line", "", () => {
        recallOpen = line;
        drawGroupSheet();
      });
      row.append(shellElement("span", "memory-words", line));
      list.append(row);
    }
  }
  groupSheet.replaceChildren(bar, list);
}

function drawGroupSheet() {
  if (recalling) return drawRecalling();
  if (arranging) return drawArranging();
  if (theming) return drawTheming();
  if (minding) return drawMinding();
  if (freeing) return drawFreeing();
  const bar = shellElement("div", "group-bar");
  const toggle = shellElement("button", "group-arrange", "Arrange groups");
  toggle.type = "button";
  toggle.addEventListener("click", () => setArranging(true));
  const looks = shellElement("button", "group-arrange", "Theme");
  looks.type = "button";
  looks.addEventListener("click", () => setTheming(true));
  const models = shellElement("button", "group-arrange", "Model");
  models.type = "button";
  models.addEventListener("click", () => setMinding(true));
  const memory = shellElement("button", "group-arrange", "Memory");
  memory.type = "button";
  memory.addEventListener("click", () => setRecalling(true));
  const free = shellElement("button", "group-arrange", "Free time");
  free.type = "button";
  free.addEventListener("click", () => setFreeing(true));
  bar.append(shellElement("span", "group-hint", "Tap a group to go to it"), memory, free, models, looks, toggle);
  const cards = [];
  for (const name of [...groups.map((entry) => entry.name), ALL]) {
    const locked = isLocked(name);
    const members = locked ? [] : name === ALL ? allOrder : membersOf(name);
    // "All" names only what is in no group: the rest is on the other cards,
    // and naming it twice is what pushed the groups off the screen.
    const grouped = new Set(groups.flatMap((entry) => entry.dashboards));
    const named = name === ALL && groups.length ? members.filter((dashboard) => !grouped.has(dashboard)) : members;
    const card = shellElement("button", locked ? "group-card locked" : "group-card");
    card.type = "button";
    card.setAttribute("aria-current", String(name === group));
    if (openAlerts.some((alert) => members.includes(alert.dashboard))) card.dataset.alert = "";
    if (members.some(hasNews)) card.dataset.news = "";
    const head = shellElement("span", "group-card-head");
    head.append(shellElement("span", "group-card-name", name), shellElement("span", "group-card-count", locked ? "Locked" : String(members.length)));
    const list = shellElement("span", "group-card-list");
    if (locked) list.append(shellElement("span", "group-hint", "Tap and enter the PIN to open"));
    else if (groups.find((entry) => entry.name === name)?.locked) list.append(shellElement("span", "group-hint", members.length ? "Open on this display until you leave it" : "Open and empty: put dashboards in it from Arrange groups"));
    if (name === ALL && groups.length) list.append(shellElement("span", "group-hint", named.length ? "Every dashboard. In no group:" : "Every dashboard"));
    for (const dashboard of named) list.append(shellElement("span", dashboard === current ? "group-card-item here" : "group-card-item", titleOf(dashboard)));
    card.append(head, list);
    card.addEventListener("click", () => chooseGroup(name));
    cards.push(card);
  }
  groupSheet.replaceChildren(bar, ...cards);
  fitGroupSheet();
}

// Draw the cards as large as will let every group be seen whole: at full
// size if they fit, and if not, closer and smaller in steps until they do.
// Past the last step the page scrolls.
const SHEET_FITS = ["", "dense", "denser"];
function fitGroupSheet() {
  groupSheet.classList.remove("dense", "denser");
  if (arranging || theming || minding || recalling || freeing || groupSheet.hidden) return;
  for (const fit of SHEET_FITS) {
    groupSheet.classList.remove("dense", "denser");
    if (fit) groupSheet.classList.add(fit);
    if (groupSheet.scrollHeight <= groupSheet.clientHeight) return;
  }
}
window.addEventListener("resize", fitGroupSheet);

function openGroupSheet() {
  arranging = false;
  theming = false;
  minding = false;
  recalling = false;
  freeing = false;
  groupSheet.classList.remove("arranging", "theming", "minding", "recalling");
  drawGroupSheet();
  groupSheet.hidden = false;
  fitGroupSheet();
  track.classList.add("zoomed");
  groupButton.setAttribute("aria-expanded", "true");
}

function closeGroupSheet() {
  groupSheet.hidden = true;
  track.classList.remove("zoomed");
  groupButton.setAttribute("aria-expanded", "false");
}

groupButton.addEventListener("click", (event) => {
  event.stopPropagation();
  if (groupSheet.hidden) openGroupSheet();
  else closeGroupSheet();
});
document.addEventListener("pointerdown", (event) => {
  // A tap on the empty space around the cards zooms back in; while arranging,
  // only Done does, so a tap that misses does not throw the work away.
  if (arranging || groupSheet.hidden || groupButton.contains(event.target)) return;
  if (event.target === groupSheet || !groupSheet.contains(event.target)) closeGroupSheet();
});
// A tap on a dashboard lands in its frame, not here: closing on blur covers it.
window.addEventListener("blur", () => {
  if (!arranging) closeGroupSheet();
});

function step(offset) {
  const next = order[order.indexOf(current) + offset];
  if (next) show(next, true);
}

track.addEventListener("scroll", () => {
  restFarFrames();
  const name = order[Math.round(track.scrollLeft / track.clientWidth)];
  if (name && name !== current) setCurrent(name);
});

// The dots stand as far apart as the space between the corners allows, and
// no further than they like: with many dashboards on a narrow screen they
// close up rather than push anything off it.
const DOT_PX = 8;
const DOT_CURRENT_PX = 22;
const DOT_GAP_PX = [2, 10];
// Held under a finger the strip grows by this much (see #dots[data-held]),
// and must still be inside its part of the dock when it has.
const DOTS_HELD_SCALE = 1.12;
function fitDots() {
  const widest = Math.floor(document.getElementById("dock-middle").clientWidth / DOTS_HELD_SCALE);
  dots.style.maxWidth = `${widest}px`;
  const room = widest - 28 - (DOT_CURRENT_PX - DOT_PX);
  const between = Math.max(order.length - 1, 1);
  const gap = Math.floor((room - order.length * DOT_PX) / between);
  dots.style.setProperty("--dot-gap", `${Math.min(Math.max(gap, DOT_GAP_PX[0]), DOT_GAP_PX[1])}px`);
}
// The room changes with the screen, and when a corner fills or empties.
new ResizeObserver(fitDots).observe(document.getElementById("dock-middle"));

// ---- Sliding along the dots ----
//
// The strip of dots is also a scroll bar. A finger slid along it moves the
// dashboards with it, continuously, as if they were one long page: the length
// of the strip stands for all of them, and the dashboard showing is always
// the one whose dot is under the finger. Letting go settles on whichever
// dashboard is nearest. A tap that does not move is still a tap on a dot.

const SLIDE_SLOP_PX = 6;
const SETTLE_MS = 450;
let slide = null;
let settleTimer = null;

// While a finger is on the strip it stands out (see #dots[data-held] in the
// stylesheet) and the dashboard it has reached is named above it.
function holdDots(held) {
  if (held) dots.dataset.held = "";
  else delete dots.dataset.held;
  // The name goes over the middle of the dots, kept clear of the screen's edges.
  const box = dots.getBoundingClientRect();
  const middle = Math.min(Math.max(box.left + box.width / 2, 110), window.innerWidth - 110);
  dotsLabel.style.setProperty("--dots-middle", `${middle}px`);
  dotsLabel.hidden = !held;
  nameHeld();
}

function nameHeld() {
  if (dotsLabel.hidden) return;
  dotsLabel.textContent = entries.get(current)?.frame.title ?? "";
}

dots.addEventListener("pointerdown", (event) => {
  if (order.length < 2) return;
  slide = { pointer: event.pointerId, startX: event.clientX, moved: false };
  holdDots(true);
});

dots.addEventListener("pointermove", (event) => {
  if (slide?.pointer !== event.pointerId) return;
  const distance = event.clientX - slide.startX;
  if (!slide.moved) {
    if (Math.abs(distance) < SLIDE_SLOP_PX) return;
    slide.moved = true;
    clearTimeout(settleTimer);
    // From here the strip keeps the finger, even when it strays off the dots.
    // Not before: a tap must still land on the dot under it.
    dots.setPointerCapture(event.pointerId);
    // The dashboards must follow the finger, not jump from one to the next.
    track.classList.add("sliding");
  }
  // Where the finger is between the first dot and the last is how far along
  // the dashboards are. Measured afresh each time, because the strip grows
  // while it is held and the dot of the dashboard showing is wider than the
  // rest, so the dots are not where they were when the finger came down.
  const first = entries.get(order[0]).dot.getBoundingClientRect();
  const last = entries.get(order.at(-1)).dot.getBoundingClientRect();
  const from = first.left + first.width / 2;
  const to = last.left + last.width / 2;
  const along = Math.min(1, Math.max(0, (event.clientX - from) / Math.max(to - from, 1)));
  track.scrollLeft = along * (track.scrollWidth - track.clientWidth);
});

function endSlide(event) {
  if (slide?.pointer !== event.pointerId) return;
  const { moved } = slide;
  slide = null;
  holdDots(false);
  if (!moved) return;
  const nearest = order[Math.round(track.scrollLeft / track.clientWidth)] ?? current;
  show(nearest, true);
  // Snapping comes back once the dashboard has settled into place.
  settleTimer = setTimeout(() => track.classList.remove("sliding"), SETTLE_MS);
  // The release must not also count as a tap on whichever dot is under it.
  dots.addEventListener("click", stopClick, true);
  setTimeout(() => dots.removeEventListener("click", stopClick, true), 0);
}

function stopClick(click) {
  click.stopPropagation();
  click.preventDefault();
}

dots.addEventListener("pointerup", endSlide);
dots.addEventListener("pointercancel", endSlide);
// A finger that lifts just off the strip without having slid still lets go.
window.addEventListener("pointerup", endSlide);
window.addEventListener("pointercancel", endSlide);

window.addEventListener("resize", () => show(current, false));

// Whether keys pressed now are words being written, and not for the display.
function writing(event) {
  return Boolean(event.target?.closest?.("input, textarea, select, [contenteditable]"));
}

window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !panel.hidden) closePanel();
  if (writing(event) || event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === "ArrowRight") step(1);
  if (event.key === "ArrowLeft") step(-1);
  // On a keyboard, one key begins a message to Clank.
  if (event.key === "/" && !typeButton.hidden && !typing()) {
    event.preventDefault();
    typeButton.click();
  }
});

// Requests from the dashboards themselves.
window.addEventListener("message", (event) => {
  if (event.origin !== location.origin) return;
  const message = event.data ?? {};
  // While Clank presses things on a dashboard, it may take the display to
  // another one and nothing more: the rest is a person's to ask for.
  const board = event.source?.clankBoard;
  if (board?.handOn?.() && message.type !== "step" && message.type !== "show") return board.refuseHand();
  if (message.type === "step") step(message.offset);
  if (message.type === "show") {
    if (entries.has(message.name)) show(message.name, true);
    else pendingShow = message.name;
    // A widget sent the display to another dashboard with something in mind:
    // a widget to fill the screen, a tab, things picked there.
    const { widget, tab, values } = message;
    entries.get(message.name)?.frame.contentWindow?.postMessage({ type: "arrive", widget, tab, values }, location.origin);
  }
  // A dashboard's settings want the order to change: the dashboards of the
  // group in view, in the strip's order, and every dashboard this display has.
  if (message.type === "order?") {
    const reply = {
      type: "order",
      group,
      members: order.map((name) => ({ name, title: titleOf(name) })),
      all: allOrder,
    };
    event.source?.postMessage(reply, location.origin);
  }
  // A widget's button handed Clank a request ("Put this game on").
  if (message.type === "ask" && typeof message.text === "string" && message.text.trim()) {
    sendOrWait(message.text.trim().slice(0, 2000));
  }
  // A dashboard's settings for this display's sleep mode and screensaver:
  // asking what they are, changing them, and going to sleep now.
  if (message.type === "rest" && message.settings) keepRest(message.settings);
  if (message.type === "rest" || message.type === "rest?") event.source?.postMessage({ type: "rest-is", settings: restSettings, photos: restPhotos.length }, location.origin);
  if (message.type === "sleep-now") {
    sleepAsked = true;
    checkRest();
  }
});

// ---- Keep the screen on while the display is open ----
//
// On a secure origin (HTTPS or localhost) the Screen Wake Lock API does this
// properly. Elsewhere the API does not exist, so a tiny silent video is played
// in a loop instead, which phones also treat as a reason to stay awake. The
// video can only start from a touch, so dashboards call keepScreenAwake() on
// the first tap (see dashboard.js).

let wakeLock = null;
const awakeVideo = document.createElement("video");
awakeVideo.src = "/client/keep-awake.mp4";
awakeVideo.loop = true;
awakeVideo.playsInline = true;
awakeVideo.setAttribute("playsinline", "");
awakeVideo.style.cssText = "position:fixed;width:1px;height:1px;opacity:0;pointer-events:none";
document.body.append(awakeVideo);

async function requestWakeLock() {
  if (wakeLock && !wakeLock.released) return;
  try {
    wakeLock = await navigator.wakeLock.request("screen");
  } catch {
    // Refused (page hidden, battery saver); tried again on the next tap or return.
  }
}

function keepScreenAwake() {
  if (document.visibilityState !== "visible") return;
  if ("wakeLock" in navigator) requestWakeLock();
  else if (awakeVideo.paused) awakeVideo.play().catch(() => {});
}

// The lock is dropped whenever the page is hidden, so take it again on return.
document.addEventListener("visibilitychange", keepScreenAwake);
window.addEventListener("pointerup", keepScreenAwake);
keepScreenAwake();

// ---- Tap to talk ----
//
// Tap the button, speak, tap again. The recording goes to the server, which answers with a stream of JSON lines:
// what it heard, the reply as it is written, and the reply's speech one
// sentence at a time. The exchange is shown in a panel that stays put until it
// is closed, so a long answer can be read, scrolled and replied to.

const MAX_LISTEN_MS = 30000;
// How long the panel stays after Clank finishes, unless it is being used:
// long enough to read a reply that was not spoken, and only a moment after
// one that was heard.
const PANEL_LINGER_MS = 20000;
const PANEL_HEARD_LINGER_MS = 4000;
const PANEL_CARD_LINGER_MS = 25000;
const PANEL_FADE_MS = 400;
const LISTENING_TEXT = "Listening…";
const talkButton = document.getElementById("talk");
const stopButton = document.getElementById("stop");
const panel = document.getElementById("answer");
const panelLog = document.getElementById("answer-log");
let recorder = null;
// Set when the second tap comes before the microphone has finished opening.
let stopWhenReady = false;
let listenTimer = null;
let hideTimer = null;
// The two lines of the exchange in progress: what was said, and the reply.
let heardLine = null;
let replyLine = null;
// True once the person has touched the panel; it then stays until closed.
let panelHeld = false;

// Replies play through one <audio> element, a sentence at a time. An audio
// element follows whatever the device is using for sound (its speaker, wired
// headphones, AirPods) and keeps working when that changes mid-conversation.
const speaker = new Audio();
let speakerUnlocked = false;
let speakerUnlocking = false;
let speechQueue = [];
// How often, in seconds of speech, its loudness is read for his mouth.
const SPEECH_STEP = 0.05;
let speechPlaying = false;
// The browser refused to play without a touch; the next touch starts it.
let speechBlocked = false;
// True once the server has sent everything for the current turn.
let turnComplete = true;
// Lets a tap on the button call off a request that is still being worked on.
let turnAbort = null;
// Set when the client's files changed while Clank was mid-turn; reloading then
// would cut him off, so it waits until he has finished speaking.
let reloadWaiting = false;

// Problems on a phone cannot be seen from the server, so they are sent to its log.
function reportProblem(text) {
  fetch("/api/client-log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: text }),
  }).catch(() => {});
}

// His face on the button (face.js) says what he is doing: the state he is in,
// a smile for a moment once he has answered, and eyes shut while he
// is not ready yet or the display is dimmed for the night. A stopped or failed
// request gets no smile.
const head = clankHead();
talkButton.append(head.node);
const PLEASED_MS = 2200;
const BLINK_EVERY_MS = [3500, 9000];
let answered = false;
let pleasedTimer = null;
let nightDimmed = false;

function showFace() {
  const state = talkButton.dataset.state;
  if (state !== "idle") {
    clearTimeout(pleasedTimer);
    pleasedTimer = null;
    return head.wear(state);
  }
  if (pleasedTimer) return head.wear("pleased");
  head.wear(nightDimmed || talkButton.dataset.ready === "false" ? "asleep" : "waiting");
}

function smile() {
  clearTimeout(pleasedTimer);
  pleasedTimer = setTimeout(() => {
    pleasedTimer = null;
    showFace();
  }, PLEASED_MS);
  showFace();
}

function blinkSoon() {
  const [least, most] = BLINK_EVERY_MS;
  setTimeout(() => {
    if (!document.hidden && !matchMedia("(prefers-reduced-motion: reduce)").matches) head.blink();
    blinkSoon();
  }, least + Math.random() * (most - least));
}
blinkSoon();

function setVoiceState(state) {
  talkButton.dataset.state = state;
  showFace();
  document.body.dataset.clank = state;
  if (state !== "listening") takeLevel(0, true);
  stopButton.hidden = state !== "thinking" && state !== "speaking";
  // Dashboards are told, so that one making a sound of its own (the radio)
  // can go quiet while Clank is spoken to and while he speaks.
  for (const entry of entries.values()) entry.frame.contentWindow?.postMessage({ type: "voice-state", state }, location.origin);
}

// Cut his speech short and drop the request, which ends his work on the
// server. What he has already changed stays changed. A typed or tapped
// request outlives its connection there, so it is told to stop.
function stopClank() {
  answered = false;
  stopSpeaking();
  saying?.abort();
  saying = null;
  if (turnAbort) {
    turnAbort.abort();
    postVoice("stop", { id: turnAbort.errand ?? "" }).catch(() => {});
  }
  // What was waiting to be sent goes back in the box, not to a Clank who has
  // just been told to stop.
  if (waitingToSend.length) {
    putInBox([...waitingToSend.map((one) => one.text), composeText.value].filter(Boolean).join("\n"));
    waitingToSend.forEach((one) => one.line?.remove());
    waitingToSend = [];
  }
  earSend({ type: "cancel" });
  if (!turnComplete) endWorking(false);
  turnComplete = true;
  turnAbort = null;
  // Something quick was stopped, asked during a long piece of work: he is
  // still at that, and it can be stopped in its turn.
  if (bringBack()) return;
  setVoiceState("idle");
  settleEar();
  lingerThenClose();
}

// While he listens, his button, the foot of the screen and the mark beside
// "Listening" move with the sound the microphone hears, so that whoever is
// speaking can see they are being heard (talk.css). Ordinary speech across a
// room is around a hundredth of full scale, and close by a tenth. Ten times a
// second; the last few are kept, so that sound can be seen to travel.
const levels = [0, 0, 0, 0, 0];
const showsLevel = [talkButton, document.getElementById("hearing"), panel];

function takeLevel(loudness, still = false) {
  const heard = Math.min(1, Math.max(0, (Math.log10(loudness + 1e-5) + 2.6) / 1.6));
  if (still) levels.fill(0);
  // Up at once, and down more slowly, as a needle does.
  else levels.unshift(Math.max(heard, levels[0] * 0.7));
  levels.length = 5;
  for (const node of showsLevel) {
    for (const [name, value] of [["--l0", levels[0]], ["--l1", levels[2]], ["--l2", levels[4]]]) node.style.setProperty(name, value.toFixed(2));
  }
}

// The same for a request recorded with a tap, whose sound does not pass
// through the page: a second look at the microphone while it is open.
function watchLevel(stream) {
  let context;
  try {
    context = new AudioContext();
    const look = context.createAnalyser();
    look.fftSize = 1024;
    context.createMediaStreamSource(stream).connect(look);
    const samples = new Float32Array(look.fftSize);
    const timer = setInterval(() => {
      look.getFloatTimeDomainData(samples);
      takeLevel(Math.sqrt(samples.reduce((sum, sample) => sum + sample * sample, 0) / samples.length));
    }, 100);
    return () => {
      clearInterval(timer);
      context.close().catch(() => {});
    };
  } catch {
    // No level to show; everything else works without it.
    context?.close().catch(() => {});
    return () => {};
  }
}

// ---- The conversation panel ----

function line(className, text, tag = "p") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  panelLog.append(node);
  return node;
}

// Follow what is being said, unless the person has scrolled up to read:
// `anyway` is for what they have just done themselves.
let following = true;

function scrollPanelToEnd(anyway = false) {
  if (anyway) following = true;
  if (live.card?.isConnected && !anyway) {
    // A card is read from its top: what was asked is put at the top of the
    // panel, as far as there is enough below it.
    if (following) panelLog.scrollTop = (heardLine?.isConnected ? heardLine : (replyLine ?? live.card)).offsetTop - panelLog.offsetTop - 6;
    return;
  }
  if (following) panelLog.scrollTop = panelLog.scrollHeight;
}

// A picture has come, or something in a card was opened.
panelLog.addEventListener("grown", () => scrollPanelToEnd());

panelLog.addEventListener("scroll", () => {
  if (live.card?.isConnected) return;
  following = panelLog.scrollHeight - panelLog.scrollTop - panelLog.clientHeight < 48;
});

function openPanel() {
  clearTimeout(hideTimer);
  panel.classList.remove("leaving");
  panel.hidden = false;
}

function closePanel() {
  clearTimeout(hideTimer);
  panel.hidden = true;
  panel.classList.remove("typing");
  compose.hidden = true;
  composeText.blur();
  panelLog.replaceChildren();
  heardLine = null;
  replyLine = null;
  activityLine = null;
  panelHeld = false;
  following = true;
}

// Start the panel's countdown to closing by itself. It does not close while it
// is being used, or while Clank is listening for an answer to a question;
// `over` says nobody answered, so the conversation has ended.
function lingerThenClose(over = false) {
  clearTimeout(hideTimer);
  const waitingForAnswer = !over && earOpen() && replyLine?.textContent.trim().endsWith("?");
  // Steps are followed for as long as they take.
  const following = live.card?.isConnected && live.card.querySelector(".card-steps");
  if (panelHeld || waitingForAnswer || following || panel.hidden) return;
  hideTimer = setTimeout(
    () => {
      panel.classList.add("leaving");
      hideTimer = setTimeout(closePanel, PANEL_FADE_MS);
    },
    // A card is there to be looked at after he has stopped talking.
    live.card?.isConnected ? PANEL_CARD_LINGER_MS : quiet ? PANEL_LINGER_MS : PANEL_HEARD_LINGER_MS,
  );
}

// Whether the exchange in progress was typed (or tapped on a widget) and not
// spoken: after a typed one nobody is waited on to go on by voice.
let lastTyped = false;

// What came before stays, quieter, above the exchange now beginning.
function settlePast() {
  if (heardLine?.classList.contains("status")) heardLine.remove();
  panelLog.querySelectorAll(".choices, .tools, .notice").forEach((node) => node.remove());
  panelLog.querySelectorAll(".heard:not(.queued), .reply, .card").forEach((node) => node.classList.add("past"));
  heardLine = null;
  replyLine = null;
}

function beginExchange() {
  lastTyped = false;
  // A touch holds the panel open for the exchange it was reading, not for good.
  if (!typing()) panelHeld = false;
  openPanel();
  settlePast();
  heardLine = line("heard status", LISTENING_TEXT);
  scrollPanelToEnd(true);
}

function showHeard(text) {
  // The panel may have been closed while the request was on its way.
  if (!heardLine?.isConnected) {
    openPanel();
    heardLine = line("heard", "");
  }
  heardLine.textContent = text;
  heardLine.className = "heard";
  scrollPanelToEnd();
}

// The reply so far, `live.reply`, laid out again as each piece of it comes.
function showReply(more) {
  if (!live.reply.trim()) return;
  if (!replyLine?.isConnected) {
    openPanel();
    replyLine = line("reply", "", "div");
    // A card stands under what he says of it.
    if (live.card?.isConnected) live.card.before(replyLine);
  }
  writeReply(replyLine, live.reply, more);
  scrollPanelToEnd();
}

// A message from the display itself rather than from Clank. `again` is a
// request that came to nothing, offered to be sent once more.
function showNotice(text, again = "") {
  openPanel();
  if (heardLine?.classList.contains("status")) heardLine.remove();
  const notice = line("notice", text);
  if (again) {
    const row = buttons("choices", [["Try again", () => sendAnswer(again)]]);
    notice.after(row);
  }
  scrollPanelToEnd();
}

// A row of buttons in the conversation: [what it says, what it does].
function buttons(className, several) {
  const row = document.createElement("div");
  row.className = className;
  for (const [text, act] of several) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.addEventListener("click", () => act(button));
    row.append(button);
  }
  panelLog.append(row);
  return row;
}

// Under a finished reply: the answers its question invites, to tap instead
// of saying or typing them.
function offerAnswers() {
  const answers = replyLine?.isConnected ? answersTo(live.reply) : [];
  if (!answers.length) return;
  (live.card?.isConnected ? live.card : replyLine).after(buttons("choices", answers.map((answer) => [answer, () => sendAnswer(answer)])));
  scrollPanelToEnd();
}

// In a conversation being spoken, a tapped answer is taken as a spoken one
// and answered aloud; in a typed one, as if it had been typed.
function sendAnswer(answer) {
  const aloud = !typing() && !lastTyped;
  if (talkButton.dataset.state === "listening") {
    // He was waiting to hear it.
    earSend({ type: "cancel" });
    setVoiceState("idle");
  }
  sendOrWait(answer, aloud);
}

// What can be done with an exchange, under it: always under the latest while
// the conversation is open to type in, and under any other that is tapped.
function showTools(reply, asked) {
  panelLog.querySelectorAll(".tools").forEach((node) => node.remove());
  const said = reply.dataset.said ?? reply.innerText;
  const offered = [];
  if (navigator.clipboard) {
    offered.push(["Copy", (button) => navigator.clipboard.writeText(reply.innerText.trim()).then(() => (button.textContent = "Copied")).catch(() => {})]);
  }
  offered.push(["Read aloud", () => sayAgain(said)]);
  if (asked) offered.push(["Edit request", () => putInBox(asked)]);
  if (reply === [...panelLog.querySelectorAll(".reply")].at(-1) || !reply.classList.contains("past")) offered.push(["New chat", newConversation]);
  const row = buttons("tools", offered);
  let after = reply;
  while (after.nextElementSibling?.matches(".choices, .card")) after = after.nextElementSibling;
  after.after(row);
  scrollPanelToEnd();
}

panelLog.addEventListener("click", (event) => {
  const link = event.target.closest("a");
  if (link && window.ClankShell?.openLink) {
    // Inside the app a link opens in the tablet's own browser or app.
    event.preventDefault();
    window.ClankShell.openLink(link.href);
    return;
  }
  if (link || event.target.closest("button") || !typing() || String(getSelection())) return;
  const said = event.target.closest(".heard, .reply");
  if (!said) return;
  const reply = said.classList.contains("reply") ? said : said.nextElementSibling;
  const asked = said.classList.contains("heard") ? said : said.previousElementSibling;
  if (reply?.classList.contains("reply")) showTools(reply, asked?.classList.contains("heard") ? asked.textContent : "");
});

panel.addEventListener("pointerdown", () => {
  panelHeld = true;
  clearTimeout(hideTimer);
});
document.getElementById("answer-close").addEventListener("click", closePanel);

// ---- Speaking ----

// Tell the system what the page is doing with sound, where it lets us (iOS).
// While recording it must be "play-and-record"; afterwards "playback" sends
// speech to the normal output at full quality instead of the phone's earpiece.
// With hands-free listening the microphone is open all the time, so the
// session stays "play-and-record": iOS refuses to open a microphone under
// "playback" ("AudioSession category is not compatible with audio capture").
function setAudioSession(type) {
  if (!navigator.audioSession) return;
  navigator.audioSession.type = type === "playback" && (ear || hearing()) ? "play-and-record" : type;
}

// A moment of silence as a WAV file, used to start the speaker from a touch.
function silentClip() {
  const sampleRate = 22050;
  const samples = sampleRate / 10;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  return URL.createObjectURL(new Blob([view], { type: "audio/wav" }));
}

const SILENCE_URL = silentClip();

// Browsers only let a page play sound after a touch on it. Every touch, on the
// shell or inside a dashboard, runs this: the first one starts the speaker on
// silence so it may play by itself later, and one after a refused playback
// starts the speech that was waiting.
function unlockAudio() {
  liftDim();
  touched();
  // The hands-free microphone may be waiting for a touch as well.
  if (ear?.context.state === "suspended") ear.context.resume().catch(() => {});
  // So may an alarm the browser would not sound without a touch.
  soundAlarm();
  if (speechBlocked) {
    speechBlocked = false;
    playNextSpeech();
    return;
  }
  // One touch raises several events; only the first may start the speaker, or
  // each would cut off the one before.
  if (speakerUnlocked || speakerUnlocking || speechPlaying) return;
  speakerUnlocking = true;
  speaker.src = SILENCE_URL;
  speaker
    .play()
    .then(() => (speakerUnlocked = true))
    .catch((error) => reportProblem(`speaker unlock refused: ${error.name}: ${error.message}`))
    .finally(() => (speakerUnlocking = false));
}

for (const type of ["touchend", "pointerup", "click"]) {
  document.addEventListener(type, unlockAudio, true);
}

// ---- His voice, on or off ----
//
// A button in the dock turns Clank's voice off for this display, and on
// again. Off, he still hears and still answers, but in writing only: the
// server is told, so it makes no speech at all. Turning it off while he is
// talking stops him at once, and whatever he is doing carries on. The choice
// is kept on the display.

const QUIET_KEY = "desk-display.quiet";
const voiceButton = document.getElementById("voice");
let quiet = false;
try {
  quiet = localStorage.getItem(QUIET_KEY) === "1";
} catch {
  // Storage can be unavailable (private window); he simply speaks.
}

function showQuiet() {
  voiceButton.setAttribute("aria-pressed", String(!quiet));
  voiceButton.setAttribute("aria-label", quiet ? "Clank's voice is off. Turn it on" : "Clank's voice is on. Turn it off");
}

voiceButton.addEventListener("click", () => {
  quiet = !quiet;
  showQuiet();
  try {
    localStorage.setItem(QUIET_KEY, quiet ? "1" : "");
  } catch {
    // Kept until the page is closed, then.
  }
  // The server learns with the next request; one under way is hushed here.
  earSend({ type: "view", ...currentView() });
  if (quiet && (speechPlaying || speechQueue.length)) {
    stopSpeaking();
    speechFinished();
  }
});
showQuiet();

function stopSpeaking() {
  speechQueue.forEach((piece) => URL.revokeObjectURL(piece.url));
  speechQueue = [];
  if (speechPlaying) earSend({ type: "speaking", on: false });
  speechPlaying = false;
  speechBlocked = false;
  // The first tap on the talk button both starts the speaker on silence and
  // starts listening; pausing here would cancel that start before it finishes.
  if (!speakerUnlocking) speaker.pause();
}

function speechFinished() {
  // The server stops listening for the wake phrase while his voice sounds
  // (it can mistake his voice for it), and is told here that it has stopped.
  if (speechPlaying) earSend({ type: "speaking", on: false });
  speechPlaying = false;
  if (!turnComplete) {
    // Clank has said what he will do and is now doing it.
    setVoiceState("thinking");
    return;
  }
  // More of a reply being read out again is on its way.
  if (saying) return;
  // That was something asked during a long piece of work. Back to the work,
  // unless he asked something himself and there is a microphone to answer to.
  const asksBack = earOpen() && !ear?.spent && !typing() && !lastTyped && replyLine?.textContent.trim().endsWith("?");
  if (behind && !asksBack && bringBack()) return;
  // Something typed while he was at work: it is next.
  if (sendWaiting()) return;
  if (talkButton.dataset.state !== "listening") {
    setVoiceState("idle");
    if (answered) smile();
  }
  answered = false;
  lingerThenClose();
  afterReply();
  // A new version of the client arrived mid-conversation; take it now.
  if (reloadWaiting) setTimeout(() => location.reload(), PANEL_LINGER_MS);
}

function playNextSpeech() {
  const piece = speechQueue[0];
  if (!piece) return speechFinished();
  speakerUnlocked = true;
  // Sentence by sentence the server is told his voice is sounding, and
  // whether this sentence could be mistaken for the wake phrase.
  earSend({ type: "speaking", on: true, risky: piece.risky });
  speechPlaying = true;
  setVoiceState("speaking");
  speaker.src = piece.url;
  moveMouth(piece.levels);
  speaker.play().catch((error) => {
    reportProblem(`speech refused: ${error.name}: ${error.message}`);
    if (error.name === "NotAllowedError") {
      // Keep everything queued and wait for a touch.
      earSend({ type: "speaking", on: false });
      speechPlaying = false;
      speechBlocked = true;
      setVoiceState("idle");
      showNotice("Tap anywhere to hear Clank.");
      return;
    }
    // This piece cannot be played; do not leave the rest stuck behind it.
    URL.revokeObjectURL(speechQueue.shift().url);
    playNextSpeech();
  });
}

// His mouth opens with the sentence being heard. How loud it is at each moment
// was read from the sound itself when it came, so the player is left alone:
// listening in on it would take the sound away from the device's own choice of
// speaker.
const MOUTH_MS = 70;
let mouthTimer = null;

function moveMouth(levels) {
  clearInterval(mouthTimer);
  if (!levels) return head.say(null);
  const show = () => {
    if (!speechPlaying) return clearInterval(mouthTimer);
    head.say(levels[Math.floor(speaker.currentTime / SPEECH_STEP)] ?? 0);
  };
  show();
  mouthTimer = setInterval(show, MOUTH_MS);
}

speaker.addEventListener("ended", () => {
  if (!speechPlaying) return;
  URL.revokeObjectURL(speechQueue.shift().url);
  playNextSpeech();
});

function queueSpeech(base64, risky = true, asked = false) {
  // His voice was turned off after the request was sent, or this is a
  // request taken up again part way, whose first words are long said. A
  // reply that was asked to be read out is.
  if ((quiet || takenUp) && !asked) return;
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  speechQueue.push({ url: URL.createObjectURL(new Blob([bytes], { type: "audio/wav" })), risky, levels: speechLevels(bytes, SPEECH_STEP) });
  if (!speechPlaying && !speechBlocked) playNextSpeech();
}

// Read a reply out, again or for the first time.
let saying = null;

async function sayAgain(text) {
  if (!turnComplete) return;
  stopSpeaking();
  saying?.abort();
  const mine = new AbortController();
  saying = mine;
  setVoiceState("speaking");
  try {
    const response = await postVoice("say", { text }, mine.signal);
    if (!response.ok) throw new Error("Clank's voice is not ready.");
    await readLines(response, (event) => queueSpeech(event.data, event.risky !== false, true));
  } catch (error) {
    if (error.name !== "AbortError") showNotice(error.message);
  }
  if (saying !== mine) return;
  saying = null;
  if (!speechPlaying && !speechBlocked) speechFinished();
}

// ---- A turn ----

function handleVoiceEvent(event) {
  if (event.type === "transcript") {
    // Words heard after a reply begin a new exchange, however it was begun:
    // they never go over the last one, nor the reply under the last reply.
    if (replyLine) settlePast();
    live.heard = event.text;
    if (overheard) {
      // They were for him after all.
      overheard = false;
      workingPill.hidden = false;
    } else if (!lastTyped && !takenUp) {
      gotIt();
    }
    showHeard(event.text);
    // From here he is thinking; say so under what was heard.
    showActivity(lastActivity);
  }
  // From here he can be asked something else while he goes on.
  if (event.type === "job") live.job = true;
  if (event.type === "instead") dropBehind();
  // It waits for the work he is at, in sight, and goes when that is done.
  if (event.type === "later" && !waitingToSend.some((one) => one.text === event.text)) {
    waitingToSend.push({ text: event.text, aloud: event.aloud, line: null });
  }
  if (event.type === "text" && !heardLine?.isConnected && live.heard && event.delta.trim()) {
    // Something else was said since this was asked: say again what it was.
    openPanel();
    heardLine = line("heard", live.heard);
  }
  if (event.type === "text") {
    live.reply += event.delta;
    showReply(true);
    // His words go above the line that says what he is doing.
    if (activityLine?.isConnected) panelLog.append(activityLine);
  }
  // His reply, kept on this device as the panel over the game keeps it, so
  // that a widget that asked (the battle tab) can keep what he said.
  if (event.type === "text" || event.type === "done") {
    try {
      const kept = JSON.parse(localStorage.getItem("clank-last-reply") ?? "null");
      const at = kept && kept.asked === live.heard.slice(0, 60) && !kept.done ? kept.at : Date.now();
      localStorage.setItem("clank-last-reply", JSON.stringify({ asked: live.heard.slice(0, 60), text: plainReply(live.reply), at, done: event.type === "done" }));
    } catch {
      // Nowhere to keep it.
    }
  }
  if (event.type === "activity") showActivity(event.text);
  if (event.type === "card") {
    openPanel();
    live.card?.remove();
    live.card = cardOf(event.card);
    panelLog.append(live.card);
    if (activityLine?.isConnected) panelLog.append(activityLine);
    scrollPanelToEnd();
  }
  if (event.type === "audio") queueSpeech(event.data, event.risky !== false);
  if (event.type === "error") showNotice(event.message, live.heard);
  if (event.type === "done") {
    // A question back is not something finished.
    answered = !live.reply.trim().endsWith("?");
    showReply(false);
    if (replyLine) replyLine.dataset.said = live.reply.trim();
    offerAnswers();
    if (typing() && replyLine?.isConnected) showTools(replyLine, live.heard);
  }
}

// ---- Showing that Clank is working ----
//
// From the moment a request is his until his answer is complete, a pill in
// the dock says what he is doing and for how long, whether or not the
// conversation panel is open, and the panel carries the same line under his
// first words. When he finishes a job that took a while, the pill says so for
// a few seconds before it goes.

// A long piece of work goes on while something else is asked: it is put
// behind, and what comes of it is kept, until that has been answered. Then it
// is what he is at again. `of` is the number the server gives a spoken
// request, to tell the two apart; a typed one is known by `abort`.
let behind = null;

// Put what he is at behind what is about to be asked. Whether it can be: only
// a long piece of work goes on beside something else.
function putBehind() {
  if (turnComplete || behind || !live.job) return false;
  behind = { live, startedAt: turnStartedAt, activity: lastActivity, typed: lastTyped, takenUp, abort: turnAbort, kept: [], over: false };
  if (heardLine?.classList.contains("status")) heardLine.remove();
  activityLine?.remove();
  activityLine = null;
  turnAbort = null;
  takenUp = false;
  turnComplete = true;
  return true;
}

// What happens in the work behind, while it is there.
function keepBehind(event) {
  if (event.type === "activity") behind.activity = event.text;
  if (event.type !== "working") behind.kept.push(event);
  if (["done", "error", "nothing"].includes(event.type)) behind.over = true;
}

// Take it up again. Whether there was any.
function bringBack() {
  if (!behind) return false;
  const back = behind;
  behind = null;
  settlePast();
  earSend({ type: "resume" });
  ({ live, takenUp, typed: lastTyped, abort: turnAbort, startedAt: turnStartedAt, activity: lastActivity } = back);
  overheard = false;
  turnComplete = false;
  clearTimeout(workingTimer);
  clearInterval(workingTimer);
  workingPill.hidden = false;
  workingPill.classList.remove("done");
  workingTimer = setInterval(showWorking, 1000);
  setVoiceState("thinking");
  showActivity(lastActivity);
  for (const event of back.kept) handleVoiceEvent(event);
  if (back.over) finishTurn();
  return true;
}

// It was given up for what was just asked.
function dropBehind() {
  if (!behind) return;
  if (behind.live.of) givenUp = behind.live.of;
  if (behind.abort) {
    behind.abort.dropped = true;
    behind.abort.abort();
  }
  behind = null;
}
// The last spoken request given up so: what still comes of it is not shown.
let givenUp = 0;

const workingPill = document.getElementById("working");
const workingText = document.getElementById("working-text");
const workingTime = document.getElementById("working-time");
// A job shorter than this needs no announcement that it is done.
const DONE_WORTH_SAYING_MS = 8000;
const DONE_SHOWN_MS = 7000;
// The exchange in progress, kept so that it can be shown again if the panel
// is closed and reopened before Clank has finished.
let live = { heard: "", reply: "" };
let turnStartedAt = 0;
let workingTimer = null;
let activityLine = null;
let lastActivity = "";
// Words heard after a reply, with no wake phrase, that may not be for him:
// nothing is shown of them until he takes them up.
let overheard = false;
// The request in hand began before this page did, or its events were missed
// and are being caught up on: what he has said of it is shown and not spoken.
let takenUp = false;

function elapsed(milliseconds) {
  const seconds = Math.floor(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function showWorking() {
  const time = elapsed(Date.now() - turnStartedAt);
  // What the box is for changes while he is at a long piece of work.
  composeText.placeholder = live.job && !turnComplete ? "Ask something else, or change what he's doing" : "Type to Clank";
  workingText.textContent = lastActivity;
  workingTime.textContent = time;
  if (activityLine?.isConnected) activityLine.textContent = `${lastActivity} · ${time}`;
}

function showActivity(text) {
  lastActivity = text;
  if (!panel.hidden) {
    if (!activityLine?.isConnected) activityLine = line("activity", "");
    panelLog.append(activityLine);
    scrollPanelToEnd();
  }
  showWorking();
}

function beginTurn() {
  turnComplete = false;
  answered = false;
  turnStartedAt = Date.now();
  live = { heard: "", reply: "" };
  lastActivity = "Thinking";
  clearTimeout(workingTimer);
  clearInterval(workingTimer);
  workingPill.hidden = overheard;
  workingPill.classList.remove("done");
  workingTimer = setInterval(showWorking, 1000);
  showWorking();
}

// `finished` is false when the turn was stopped or came to nothing.
function endWorking(finished) {
  clearInterval(workingTimer);
  composeText.placeholder = "Type to Clank";
  activityLine?.remove();
  activityLine = null;
  const took = Date.now() - turnStartedAt;
  if (!finished || !turnStartedAt || took < DONE_WORTH_SAYING_MS) {
    workingPill.hidden = true;
    return;
  }
  workingPill.classList.add("done");
  workingText.textContent = "Done";
  workingTime.textContent = `in ${elapsed(took)}`;
  workingTimer = setTimeout(() => (workingPill.hidden = true), DONE_SHOWN_MS);
}

stopButton.addEventListener("click", stopClank);

// The pill opens the conversation, to read what he said and what he is doing.
// A finger wants to read, not to have a keyboard come up over what it reads.
workingPill.addEventListener("click", () => openConversation(matchMedia("(hover: hover)").matches));

function finishTurn() {
  if (!turnComplete) endWorking(true);
  turnComplete = true;
  turnAbort = null;
  takenUp = false;
  overheard = false;
  if (!speechPlaying && !speechBlocked) speechFinished();
}

// Which dashboard this device shows and how big, so the server can draw the
// same view for Clank to look at.
function currentView() {
  const view = entries.get(current)?.frame.getBoundingClientRect();
  return {
    dashboard: current ?? "",
    width: Math.round(view?.width ?? window.innerWidth),
    height: Math.round(view?.height ?? window.innerHeight),
    // Whether his voice is off here, so that nothing is spoken.
    quiet: quiet ? "1" : "",
    // What this device can do with its other apps, so that what is asked
    // for here opens here.
    shell: shellKind(),
  };
}

// Every small thing asked of the server about the conversation.
function postVoice(what, body = {}, signal = undefined) {
  return fetch(`/api/voice/${what}`, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// The server says something at least every five seconds while he works; a
// connection silent for much longer than that is dead, though a phone that
// was put away may not have noticed.
const SILENT_MS = 16000;

// Read JSON lines from the server as they arrive, giving each to `take`.
async function readLines(response, take) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = "";
  for (;;) {
    let timer = null;
    const silence = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new TypeError("the connection went quiet")), SILENT_MS);
    });
    let piece;
    try {
      piece = await Promise.race([reader.read(), silence]);
    } catch (error) {
      reader.cancel().catch(() => {});
      throw error;
    } finally {
      clearTimeout(timer);
    }
    if (piece.done) break;
    pending += decoder.decode(piece.value, { stream: true });
    const lines = pending.split("\n");
    pending = lines.pop();
    lines.filter(Boolean).forEach((text) => take(JSON.parse(text)));
  }
}

// How long a lost connection is tried again for, before saying so.
const RECONNECT_FOR_MS = 90000;
const RECONNECTING = "Reconnecting";

const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

// See a typed or tapped request through. `ask` sends it. He goes on with it
// on the server whatever becomes of this page's connection, so one that is
// lost is taken up again from the event it stopped at.
async function followTurn(ask) {
  const mine = new AbortController();
  turnAbort = mine;
  let seen = 0;
  let over = false;
  const take = (event) => {
    if (event.type !== "working") seen += 1;
    over = over || ["done", "error", "nothing"].includes(event.type);
    if (behind?.abort === mine) keepBehind(event);
    else handleVoiceEvent(event);
  };
  let asked = false;
  let lostAt = 0;
  let doing = "Thinking";
  try {
    for (;;) {
      try {
        const response = await (asked ? fetch(`/api/voice/live?from=${seen}&id=${mine.errand ?? ""}`, { signal: mine.signal, cache: "no-store" }) : ask(mine.signal));
        if (response.status === 204) throw Object.assign(new Error("Clank lost track of that request. Please ask again."), { final: true });
        if (!response.ok) {
          // He never took it, or the server is on its way back up.
          if (!asked) throw Object.assign(new Error("Clank is not available right now."), { final: true });
          throw new TypeError(`answered ${response.status}`);
        }
        const again = asked;
        asked = true;
        mine.errand = response.headers.get("X-Errand") ?? mine.errand;
        lostAt = 0;
        if (lastActivity === RECONNECTING && turnAbort === mine) lastActivity = doing;
        await readLines(response, take);
        if (over || again) break;
      } catch (error) {
        if (error.name === "AbortError" || error.final) throw error;
        // One that never arrived cannot be told from one that did, so the
        // server is asked before it is ever sent twice.
        if (!asked) {
          reportProblem(`a request may not have arrived: ${error.message}`);
          const known = await fetch("/api/voice/conversation", { cache: "no-store" }).then((reply) => reply.json()).catch(() => null);
          if (!known?.for || known.for * 1000 > Date.now() - turnStartedAt + 1500) throw new Error("That did not reach Clank. Check this device's connection.");
        }
        asked = true;
        if (!lostAt) lostAt = Date.now();
        // Time spent put away does not count: a phone picked up again an
        // hour later still wants its answer.
        if (document.visibilityState === "visible" && Date.now() - lostAt > RECONNECT_FOR_MS) throw new Error("The connection to Clank was lost. He may still be working on it.");
        if (turnAbort === mine) {
          if (lastActivity !== RECONNECTING) doing = lastActivity;
          lastActivity = RECONNECTING;
        }
        await pause(1500);
        if (document.visibilityState !== "visible") {
          await new Promise((resolve) => document.addEventListener("visibilitychange", resolve, { once: true }));
          lostAt = Date.now();
        }
      }
    }
  } catch (error) {
    if (mine.dropped) return;
    if (error.name === "AbortError") showNotice("Stopped.");
    else if (behind?.abort === mine) keepBehind({ type: "error", message: error.message });
    else {
      reportProblem(`a request failed: ${error.name}: ${error.message}`);
      showNotice(error.message, live.heard);
    }
  }
  if (behind?.abort === mine) behind.over = true;
  // Another request may have begun since this one was stopped.
  if (turnAbort === mine) finishTurn();
}

async function sendRecording(recording) {
  beginTurn();
  await followTurn((signal) =>
    fetch(`/api/voice/turn?${new URLSearchParams({ ...currentView(), later: "1" })}`, {
      signal,
      method: "POST",
      headers: { "Content-Type": recording.type.split(";")[0] || "audio/webm" },
      body: recording,
    }),
  );
  // The microphone is allowed now, so hands-free listening can begin.
  openEar();
}

// The page was opened again while he was still at something this display
// asked for: show what he has done and said so far, and the rest as it comes.
async function takeUpAgain() {
  if (!turnComplete) return;
  const known = await fetch("/api/voice/conversation", { cache: "no-store" }).then((reply) => reply.json()).catch(() => null);
  if (!known?.mine || !turnComplete) return;
  lastTyped = true;
  takenUp = true;
  beginTurn();
  turnStartedAt = Date.now() - Number(known.for ?? 0) * 1000;
  setVoiceState("thinking");
  await followTurn((signal) => fetch("/api/voice/live", { signal, cache: "no-store" }));
}

async function startListening() {
  stopSpeaking();
  stopWhenReady = false;
  setAudioSession("play-and-record");
  setVoiceState("listening");
  beginExchange();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (error) {
    reportProblem(`microphone refused: ${error.name}: ${error.message}`);
    showNotice("Clank needs permission to use the microphone.");
    setAudioSession("playback");
    setVoiceState("idle");
    lingerThenClose();
    return;
  }
  const chunks = [];
  recorder = new MediaRecorder(stream);
  const stopWatching = watchLevel(stream);
  recorder.addEventListener("dataavailable", (event) => chunks.push(event.data));
  recorder.addEventListener("stop", () => {
    stopWatching();
    stream.getTracks().forEach((track) => track.stop());
    setAudioSession("playback");
    sendRecording(new Blob(chunks, { type: recorder.mimeType }));
  });
  recorder.start();
  listenTimer = setTimeout(stopListening, MAX_LISTEN_MS);
  if (stopWhenReady) stopListening();
}

function stopListening() {
  clearTimeout(listenTimer);
  if (recorder?.state === "recording") {
    recorder.stop();
    setVoiceState("thinking");
  } else {
    stopWhenReady = true;
  }
}

// One tap turns listening on and the next turns it off. A tap while Clank is
// working or talking stops him instead. The touch itself is cancelled and the
// lift of the finger is what counts, so a phone never treats a press on the
// button as a gesture of its own.
talkButton.addEventListener("touchstart", (event) => event.preventDefault(), { passive: false });
talkButton.addEventListener("contextmenu", (event) => event.preventDefault());

// A touch that is cancelled never counts as `:active`, so the press is marked
// here: for as long as the finger is down, and for a moment from when it
// came down, for what a press sets off (talk.css).
const TAPPED_MS = 650;
let tappedTimer = null;

talkButton.addEventListener("pointerdown", () => {
  clearTimeout(tappedTimer);
  delete talkButton.dataset.tapped;
  // Read, so that a second press starts its movement from the beginning.
  void talkButton.offsetWidth;
  talkButton.dataset.pressed = talkButton.dataset.tapped = "";
  head.blink();
  tappedTimer = setTimeout(() => delete talkButton.dataset.tapped, TAPPED_MS);
});
for (const type of ["pointerup", "pointercancel", "pointerleave"]) {
  talkButton.addEventListener(type, () => delete talkButton.dataset.pressed);
}

talkButton.addEventListener("pointerup", () => {
  const state = talkButton.dataset.state;
  if (state === "idle" && notReady()) {
    // The one thing a tap can put right: the browser asks about the
    // microphone only when somebody has touched something.
    if (connected && serverReady) openEar(true);
    return showNotice(`Clank is not ready yet: ${notReady()}.`);
  }
  if (state === "idle") {
    if (earOpen()) listenNow();
    else startListening();
  } else if (state === "listening") {
    if (recorder?.state === "recording" || !earOpen()) stopListening();
    else {
      earSend({ type: "stop" });
      setVoiceState("thinking");
    }
  } else {
    stopClank();
  }
});

// ---- Typing to Clank ----
//
// For when nobody can speak or be spoken to. The keyboard button opens the
// conversation panel at the top of the screen with a box to type in; what is
// typed goes to Clank as a spoken request would, and his reply is shown and
// not said. The panel stays until it is closed.

const typeButton = document.getElementById("type");
const compose = document.getElementById("compose");
const composeText = document.getElementById("compose-text");

function typing() {
  return panel.classList.contains("typing");
}

// Put words in the box to be finished or changed, and sent from there.
function putInBox(text) {
  composeText.value = text;
  fitBox();
  composeText.focus();
  composeText.setSelectionRange(text.length, text.length);
}

// The box is as tall as what is in it, up to a few lines, and what is in it
// is kept if the page is loaded again.
const DRAFT_KEY = "desk-display.draft";

function fitBox() {
  composeText.style.height = "auto";
  composeText.style.height = `${composeText.scrollHeight + composeText.offsetHeight - composeText.clientHeight}px`;
  try {
    sessionStorage.setItem(DRAFT_KEY, composeText.value);
  } catch {
    // Kept until the page is closed, then.
  }
}

try {
  composeText.value = sessionStorage.getItem(DRAFT_KEY) ?? "";
} catch {
  // Nothing was kept.
}

// Clank takes a second or so to get going. He is told when somebody begins
// to type, so that it is over by the time they send it.
const EXPECT_EVERY_MS = 60000;
let expectedAt = 0;

composeText.addEventListener("input", () => {
  fitBox();
  if (!turnComplete || Date.now() - expectedAt < EXPECT_EVERY_MS) return;
  expectedAt = Date.now();
  postVoice("expect", { shell: shellKind() }).catch(() => {});
});

// How much of the screen the on-screen keyboard leaves, so the conversation
// can use what there is.
function measureRoom() {
  panel.style.setProperty("--room", `${Math.round(window.visualViewport?.height ?? window.innerHeight)}px`);
}
window.visualViewport?.addEventListener("resize", measureRoom);
window.addEventListener("resize", measureRoom);
measureRoom();

// Exchanges further apart than this have the time between them.
const APART_SECONDS = 600;

function clockTime(at) {
  return new Date(at * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

// Nothing has been said lately: what might be.
function offerSuggestions() {
  line("notice quiet", "Ask for anything, or start with one of these.");
  const some = suggestions(current ? titleOf(current) : "");
  buttons("choices", some.map(({ send, begin, label }) => [label ?? send ?? `${begin.trim()}…`, () => (send ? sendOrWait(send) : putInBox(begin))]));
}

// Leave this conversation behind: he starts the next one knowing only what
// he keeps for good.
async function newConversation() {
  const response = await postVoice("forget").catch(() => null);
  if (!response?.ok) return showNotice("Clank is in the middle of something. Try again when he is done.");
  panelLog.replaceChildren();
  heardLine = null;
  replyLine = null;
  offerSuggestions();
}

// Open the conversation: everything said to Clank and by him since it began,
// whether it was spoken or typed and whether or not the panel was closed in
// between, with the box to type in. The server keeps it for as long as Clank
// himself can continue it, which is half an hour after the last exchange. If
// he is speaking he goes on.
async function openConversation(focus = true) {
  openPanel();
  panel.classList.add("typing");
  panelHeld = true;
  compose.hidden = false;
  fitBox();
  if (focus) composeText.focus();
  let past = [];
  try {
    past = (await (await fetch("/api/voice/conversation", { cache: "no-store" })).json()).exchanges;
  } catch {
    // Out of reach of the server: show what this display has.
  }
  if (!typing()) return;
  panelLog.replaceChildren();
  heardLine = null;
  replyLine = null;
  activityLine = null;
  let last = 0;
  for (const exchange of past) {
    if (exchange.at - last > APART_SECONDS) line("time", clockTime(exchange.at));
    last = exchange.at;
    line("heard past", exchange.heard);
    replyLine = line("reply past", "", "div");
    replyLine.dataset.said = exchange.reply;
    writeReply(replyLine, exchange.reply);
    if (exchange.card) panelLog.append(cardOf(exchange.card));
  }
  if (!turnComplete) {
    // A request he is still working on is not in the server's record yet.
    replyLine = null;
    if (live.heard) heardLine = line("heard", live.heard);
    if (live.card) panelLog.append(live.card);
    showReply(true);
    showActivity(lastActivity);
  } else if (!past.length) {
    offerSuggestions();
  } else {
    // The latest is not past yet: it can still be answered.
    const latest = past.at(-1);
    live = { heard: latest.heard, reply: latest.reply };
    replyLine.classList.remove("past");
    replyLine.previousElementSibling.classList.remove("past");
    offerAnswers();
    showTools(replyLine, latest.heard);
  }
  waitingToSend.forEach((one) => (one.line = line("heard queued", one.text)));
  scrollPanelToEnd(true);
}

typeButton.addEventListener("click", () => {
  if (typing()) return closePanel();
  // Typing needs the server and Clank, but no microphone.
  if (notReady(false)) return showNotice(`Clank is not ready yet: ${notReady(false)}.`);
  openConversation();
});

async function sendTyped(text, aloud = false) {
  lastTyped = !aloud;
  stopSpeaking();
  settlePast();
  beginTurn();
  live.heard = text;
  heardLine = line("heard", text);
  showActivity(lastActivity);
  scrollPanelToEnd(true);
  setVoiceState("thinking");
  await followTurn((signal) => postVoice("text", { text, aloud, later: true, ...currentView() }, signal));
}

// Sent while he is at a long piece of work, a message is answered beside it.
// While he is at anything shorter it waits its turn, in sight, and goes when
// he has finished. {text, aloud, line}.
let waitingToSend = [];
const MAX_WAITING = 5;

function sendOrWait(text, aloud = false) {
  if (turnComplete) return sendTyped(text, aloud);
  // The same button pressed twice is one request.
  if (text === live.heard || waitingToSend.some((one) => one.text === text) || waitingToSend.length >= MAX_WAITING) return;
  if (putBehind()) return sendTyped(text, aloud);
  waitingToSend.push({ text, aloud, line: panel.hidden ? null : line("heard queued", text) });
  scrollPanelToEnd(true);
}

// Send the next of them. Whether there was one.
function sendWaiting() {
  const next = waitingToSend.shift();
  if (!next) return false;
  next.line?.remove();
  sendTyped(next.text, next.aloud);
  // What is still waiting stays below it.
  waitingToSend.forEach((one) => one.line?.isConnected && panelLog.append(one.line));
  return true;
}

compose.addEventListener("submit", (event) => {
  event.preventDefault();
  const text = composeText.value.trim();
  if (!text) return;
  composeText.value = "";
  fitBox();
  sendOrWait(text);
});

// Enter sends, and with Shift begins a new line. An Enter that settles a
// word being composed (Japanese, Chinese) is neither.
composeText.addEventListener("keydown", (event) => {
  if (event.key !== "Enter" || event.shiftKey || event.isComposing) return;
  event.preventDefault();
  compose.requestSubmit();
});

// ---- Hands-free ----
//
// With the server's wake phrase on, the microphone stays open and its sound
// goes to the server over a socket of its own. The server listens for the
// phrase ("Hey Clank"), takes what is said next as the request and ends it
// when the speaker stops, then answers over the same socket with the events a
// tapped request gets. A tap still works, and uses the open microphone too.
// The browser only opens a microphone it has been allowed, so the first
// request on a new device is a tapped one; from then on listening starts by
// itself whenever the page opens.

// The server offers hands-free listening, and the phrase it listens for.
let earWanted = false;
let wakePhrase = "";
// The open microphone: { socket, context, stream }.
let ear = null;
let earOpening = false;
let earRetryMs = 1000;

// ---- His hearing, on or off ----
//
// A button in the dock shuts this display's microphone, and opens it again.
// Shut, nothing in the room reaches the server and the wake phrase does
// nothing here. A tap on Clank's button still works: it opens the microphone
// for that one request and lets it go when the request has been said. The
// choice is kept on the display, like the one about his voice.

const EARS_KEY = "desk-display.ears-off";
const earsButton = document.getElementById("ears");
let earsOff = false;
try {
  earsOff = localStorage.getItem(EARS_KEY) === "1";
} catch {
  // Storage can be unavailable (private window); he simply listens.
}

// This display is to listen for the wake phrase.
function hearing() {
  return earWanted && !earsOff;
}

// Inside Clank's Android app, the app is told whether hearing is on, so that
// it keeps the microphone while another app is in front and lets it go when
// hearing is turned off (Ears.java). An older app has no such thing to tell.
function tellShellHearing() {
  try {
    window.ClankShell?.hearing?.(hearing());
  } catch {
    // The app is older than this, or gone: he hears while in front, as before.
  }
}

function showEars() {
  earsButton.setAttribute("aria-pressed", String(!earsOff));
  earsButton.setAttribute("aria-label", earsOff ? "Clank is not listening. Turn his hearing on" : "Clank is listening. Turn his hearing off");
}

// Let the microphone go at once. A request that came through it may still be
// being answered, and its events come back along the same connection, so
// that stays until he has finished: closing it would stop his work.
function shutEar() {
  if (!ear || ear.spent) return;
  ear.spent = true;
  ear.stream.getTracks().forEach((track) => track.stop());
  ear.context.close().catch(() => {});
  showArmed();
  // He was waiting to be told something through it: there will be nothing.
  if (earOpen() && talkButton.dataset.state === "listening" && recorder?.state !== "recording") {
    earSend({ type: "cancel" });
    handleEarEvent({ type: "nothing" });
  }
  settleEar();
}

// Close what is left of a microphone that was let go, once nothing is coming
// back along it, and open a new one if his hearing was turned on again.
function settleEar() {
  if (!ear?.spent || !turnComplete || talkButton.dataset.state !== "idle") return;
  closeEar();
  if (hearing()) openEar();
  else setAudioSession("playback");
}

earsButton.addEventListener("click", () => {
  earsOff = !earsOff;
  showEars();
  try {
    localStorage.setItem(EARS_KEY, earsOff ? "1" : "");
  } catch {
    // Kept until the page is closed, then.
  }
  tellShellHearing();
  if (earsOff) {
    shutEar();
    showNotice("Clank is not listening. Tap his button to talk.");
    lingerThenClose();
  } else {
    settleEar();
    // The touch on the button lets the browser ask about the microphone.
    openEar(true);
    showNotice(`Clank is listening${wakePhrase ? ` for "${wakePhrase}"` : ""}.`);
    lingerThenClose();
  }
  showReady();
});

function earOpen() {
  return ear?.socket.readyState === WebSocket.OPEN;
}

// ---- Clank's button over video apps ----
//
// On the tablet, Clank's Android app keeps a small Clank button over a video
// streaming app while one is in front (Hands.java). This switch turns that
// button off and on. The app draws the button and goes on running while this
// page does not, so the choice is the app's to keep: the display asks it
// rather than remembering. A browser, or an app older than the switch, has
// nothing to ask, and there the switch is not shown.

const overButton = document.getElementById("over");

function overApps() {
  try {
    return Boolean(window.ClankShell.overApps());
  } catch {
    return true;
  }
}

function showOver() {
  const on = overApps();
  overButton.setAttribute("aria-pressed", String(on));
  overButton.setAttribute("aria-label", on ? "Clank's button shows over video apps. Turn it off" : "Clank's button does not show over video apps. Turn it on");
}

if (window.ClankShell?.setOverApps) {
  overButton.hidden = false;
  showOver();
}

overButton.addEventListener("click", () => {
  const wanted = !overApps();
  try {
    window.ClankShell.setOverApps(wanted);
  } catch {
    return;
  }
  showOver();
  showNotice(wanted ? "Clank's button will show over video apps." : "Clank's button will not show over video apps.");
  lingerThenClose();
});

// ---- Notifications while Clank is closed ----
//
// An alert is seen only on a display that is open. Where the browser can
// take notifications with no page open (a phone that keeps Clank on its Home
// Screen, a desktop browser; not the tablet's app), a bell in the dock turns
// them on for this device: the browser asks the person, hands over a
// subscription, and the server sends it each alert loud enough for a banner
// and each alarm that rings (desk_display/push.py). The bell turns them off
// again. The browser keeps the subscription; nothing is kept here.

const bellButton = document.getElementById("bell");
const canNotify = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window && window.isSecureContext;
let notifying = false;

function showBell() {
  bellButton.setAttribute("aria-pressed", String(notifying));
  bellButton.setAttribute("aria-label", notifying ? "Notifications are on for this device. Turn them off" : "Notifications are off for this device. Turn them on");
}

function tellServer(method, subscription) {
  return fetch("/api/push", {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(subscription),
  });
}

// The key the server signs with, as the browser wants it: bytes, not text.
async function serverKey() {
  const { key } = await (await fetch("/api/push")).json();
  const text = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

async function startNotifying() {
  if ((await Notification.requestPermission()) !== "granted") {
    return showNotice("Notifications are not allowed for Clank on this device. Allow them in its settings, then tap the bell again.");
  }
  const worker = await navigator.serviceWorker.register("/push-worker.js");
  await navigator.serviceWorker.ready;
  const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: await serverKey() });
  const reply = await tellServer("POST", subscription.toJSON());
  if (!reply.ok) {
    await subscription.unsubscribe();
    throw new Error(`the server answered ${reply.status}`);
  }
  notifying = true;
  showNotice("Alerts and alarms will come to this device as notifications, even with Clank closed.");
}

async function stopNotifying() {
  const worker = await navigator.serviceWorker.getRegistration("/");
  const subscription = await worker?.pushManager.getSubscription();
  if (subscription) {
    await tellServer("DELETE", { endpoint: subscription.endpoint });
    await subscription.unsubscribe();
  }
  notifying = false;
  showNotice("Notifications are off for this device.");
}

bellButton.addEventListener("click", async () => {
  bellButton.disabled = true;
  try {
    await (notifying ? stopNotifying() : startNotifying());
  } catch (error) {
    reportProblem(`notifications could not be changed: ${error.name}: ${error.message}`);
    showNotice("Notifications could not be changed just now.");
  }
  bellButton.disabled = false;
  showBell();
  lingerThenClose();
});

if (canNotify) {
  bellButton.hidden = false;
  showBell();
  // A subscription made earlier is told to the server again, which may have
  // forgotten it, and the bell shows that it is on.
  navigator.serviceWorker
    .getRegistration("/")
    .then((worker) => worker?.pushManager.getSubscription())
    .then((subscription) => {
      if (!subscription || Notification.permission !== "granted") return;
      notifying = true;
      showBell();
      tellServer("POST", subscription.toJSON()).catch(() => {});
    })
    .catch(() => {});
  // A notification that was tapped names the dashboard it came from.
  navigator.serviceWorker.addEventListener("message", (event) => {
    const name = event.data?.type === "show" ? event.data.name : null;
    if (!name) return;
    if (entries.has(name)) show(name, true);
    else pendingShow = name;
  });
}

function earSend(message) {
  if (earOpen()) ear.socket.send(JSON.stringify(message));
}

function showArmed() {
  talkButton.dataset.armed = String(earOpen() && ear.context.state === "running");
  showReady();
}

// ---- Not until Clank is ready ----
//
// The buttons to Clank do nothing until everything a request needs is in
// place: this display's connection to the server, what the server says it is
// still waiting on (speech-to-text starting, his voice and hearing loading),
// and, to talk, the open microphone. Until then they are dimmed, and a tap
// says what is being waited for. The server tells every display the moment
// any of it changes.

// The display's own connection to the server is up.
let connected = false;
// The server's word on Clank, and what it is waiting on.
let serverReady = false;
let serverWaiting = [];
// The browser's answer about the microphone, where it gives one.
let microphone = "";

// What Clank is waiting on, in words; nothing when he is ready. Without
// `toTalk`, the microphone is left out: typing does not need it.
function notReady(toTalk = true) {
  if (!connected) return "this display is not connected to the server";
  if (!serverReady) return serverWaiting.join(", and ") || "he is starting";
  if (toTalk && hearing() && window.AudioWorkletNode && !earOpen()) {
    if (microphone === "denied") return "this display is not allowed to use the microphone";
    if (microphone === "prompt") return "allow the microphone when asked, then tap again";
    return "the microphone is connecting";
  }
  return "";
}

function showReady() {
  talkButton.dataset.ready = String(!notReady());
  showFace();
  typeButton.dataset.ready = String(!notReady(false));
}

function takeVoiceReady(message) {
  const before = serverReady;
  serverReady = message.ready === true;
  serverWaiting = Array.isArray(message.waiting) ? message.waiting.map(String) : [];
  showReady();
  // He has just become ready: the microphone need not wait out its retry.
  if (serverReady && !before) openEar();
}

// A short rising pair of notes: Clank is listening.
function chime() {
  notes([[660, 0], [880, 0.09]], 0.2);
}

// One soft lower note: he has the words, and is on it.
function gotIt() {
  if (!quiet) notes([[523, 0]], 0.09);
}

function notes(several, loudness) {
  const context = ear?.context;
  if (context?.state !== "running") return;
  for (const [pitch, start] of several) {
    const tone = context.createOscillator();
    const volume = context.createGain();
    tone.frequency.value = pitch;
    volume.gain.setValueAtTime(0.0001, context.currentTime + start);
    volume.gain.exponentialRampToValueAtTime(loudness, context.currentTime + start + 0.02);
    volume.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + start + 0.16);
    tone.connect(volume).connect(context.destination);
    tone.start(context.currentTime + start);
    tone.stop(context.currentTime + start + 0.18);
  }
}

function showLevel(sound) {
  const samples = new Int16Array(sound);
  let sum = 0;
  for (let index = 0; index < samples.length; index += 4) sum += samples[index] ** 2;
  takeLevel(Math.sqrt(sum / (samples.length / 4)) / 32768);
}

function closeEar() {
  if (!ear) return;
  ear.stream.getTracks().forEach((track) => track.stop());
  ear.context.close().catch(() => {});
  if (ear.socket.readyState <= WebSocket.OPEN) ear.socket.close();
  ear = null;
  showArmed();
}

async function openEar(fromTap = false) {
  if (ear || earOpening || !hearing() || !window.AudioWorkletNode) return;
  earOpening = true;
  try {
    // Never the cause of a permission prompt, unless a tap asked: that
    // belongs to a tap. Inside Clank's Android app the app itself holds the
    // permission, and the page cannot ask the browser about it.
    if (!window.ClankShell) {
      const permission = await navigator.permissions?.query({ name: "microphone" }).catch(() => null);
      microphone = permission?.state ?? "";
      showReady();
      if (permission && permission.state !== "granted" && !(fromTap && permission.state === "prompt")) return;
    }
    setAudioSession("play-and-record");
    // The plain microphone. Asking for echo cancellation or noise suppression
    // turns on phone-call processing on an Android tablet, which cut the wake
    // phrase short and muffled it past recognising. Clank is deaf while he
    // speaks, so his own voice needs no cancelling.
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
    });
    // The browser converts the microphone to the rate the server wants.
    const context = new AudioContext({ sampleRate: 16000 });
    await context.audioWorklet.addModule("/client/ear-worklet.js");
    const pieces = new AudioWorkletNode(context, "ear");
    // Sound only flows through a node that leads somewhere, so it leads to
    // the speaker at no volume.
    const silent = context.createGain();
    silent.gain.value = 0;
    context.createMediaStreamSource(stream).connect(pieces).connect(silent).connect(context.destination);
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${location.host}/ws/listen`);
    ear = { socket, context, stream };
    pieces.port.onmessage = (event) => {
      if (talkButton.dataset.state === "listening") showLevel(event.data);
      if (socket.readyState === WebSocket.OPEN && !ear?.spent) socket.send(event.data);
    };
    context.addEventListener("statechange", showArmed);
    socket.addEventListener("open", () => {
      earRetryMs = 1000;
      earSend({ type: "view", ...currentView() });
      showArmed();
    });
    socket.addEventListener("message", (event) => handleEarEvent(JSON.parse(event.data)));
    socket.addEventListener("close", () => {
      if (ear?.socket !== socket) return;
      closeEar();
      // A request that was under way went with the connection.
      if (behind && !behind.abort) behind = null;
      if (!turnComplete && !turnAbort) finishTurn();
      else if (talkButton.dataset.state === "listening") setVoiceState("idle");
      setTimeout(openEar, earRetryMs);
      earRetryMs = Math.min(earRetryMs * 2, 30000);
    });
  } catch (error) {
    reportProblem(`hands-free listening could not start: ${error.name}: ${error.message}`);
    if (error.name === "NotAllowedError") microphone = "denied";
    // Inside Clank's Android app this is usually the page asking before the
    // person has answered Android's own microphone question; ask again.
    if (window.ClankShell) {
      setTimeout(openEar, earRetryMs);
      earRetryMs = Math.min(earRetryMs * 2, 30000);
    }
  } finally {
    earOpening = false;
    showReady();
  }
}

// Take a request now, with no wake phrase: a tap, or an answer to a question.
function listenNow() {
  stopSpeaking();
  earSend({ type: "view", ...currentView() });
  earSend({ type: "listen" });
  chime();
  setVoiceState("listening");
  beginExchange();
}

function handleEarEvent(event) {
  if (event.of) {
    if (behind?.live.of === event.of) return keepBehind(event);
    if (event.of <= givenUp || (live.of && live.of !== event.of)) return;
    live.of = event.of;
  }
  if (event.type === "wake") {
    // Said while he was at work, the phrase has stopped that work, or if it
    // is a long one put it behind what is asked now.
    if (!putBehind() && event.interrupt) {
      if (!turnComplete) endWorking(false);
      turnComplete = true;
    }
    stopSpeaking();
    overheard = false;
    earSend({ type: "view", ...currentView() });
    // The chime says he is sure he was called. Less sure, he listens without
    // a sound, so that a television saying something like his name is not
    // answered with a noise.
    if (event.sure !== false) chime();
    setVoiceState("listening");
    beginExchange();
  } else if (event.type === "sure") {
    // A second look settled it: he was called.
    if (talkButton.dataset.state === "listening") chime();
  } else if (event.type === "follow") {
    // Whoever spoke has gone on, without the phrase, just after his reply.
    // There is no chime: he may yet judge that it was not meant for him.
    // Nor is anything opened on screen: the ring round his button says that
    // he is listening, and the conversation opens if he takes the words up.
    earSend({ type: "view", ...currentView() });
    overheard = true;
    setVoiceState("listening");
  } else if (event.type === "more") {
    // They had only stopped to think, and have gone on.
    endWorking(false);
    turnComplete = true;
    setVoiceState("listening");
  } else if (event.type === "nothing") {
    // The phrase and then silence, a false wake, or words not meant for him.
    if (!turnComplete) endWorking(false);
    turnComplete = true;
    overheard = false;
    if (heardLine?.classList.contains("status")) heardLine.remove();
    if (bringBack()) return;
    setVoiceState("idle");
    if (panelLog.childElementCount) lingerThenClose(true);
    else closePanel();
    settleEar();
  } else if (event.type === "heard") {
    beginTurn();
    setVoiceState("thinking");
  } else {
    handleVoiceEvent(event);
    if (event.type === "done" || event.type === "error") finishTurn();
  }
}

// Once a reply has been heard out: listen for the answer if Clank asked
// something, otherwise for the wake phrase again.
function afterReply() {
  // His hearing was turned off while he answered: the microphone is long
  // gone, and now so is the connection.
  if (ear?.spent) return settleEar();
  if (!earOpen()) return;
  // A typed exchange stays silent: an answer to his question is typed too.
  if (replyLine?.textContent.trim().endsWith("?") && !typing()) {
    earSend({ type: "listen" });
    chime();
    setVoiceState("listening");
    beginExchange();
  } else {
    // And, after a spoken exchange, for whoever spoke going on without it.
    earSend({ type: "resume", follow: !typing() && !lastTyped });
  }
}

// A page that was hidden may have had its microphone taken away.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  if (!ear?.spent) ear?.context.resume().catch(() => {});
  openEar();
});

// Typing needs only the server's voice side on. The microphone also needs a
// secure page (HTTPS or localhost).
const canListen = window.isSecureContext && navigator.mediaDevices && window.MediaRecorder;
fetch("/api/voice")
  .then((response) => response.json())
  .then((voice) => {
    typeButton.hidden = !voice.enabled;
    if (voice.enabled) takeUpAgain();
    if (!canListen) return;
    talkButton.hidden = !voice.enabled;
    voiceButton.hidden = !voice.enabled;
    earWanted = Boolean(voice.wake);
    wakePhrase = String(voice.wake_phrase ?? "");
    // The button for his hearing, wherever there is hearing to turn off.
    earsButton.hidden = !(voice.enabled && earWanted && window.AudioWorkletNode);
    showEars();
    tellShellHearing();
    takeVoiceReady(voice);
    if (voice.wake_phrase) talkButton.setAttribute("aria-label", `Talk to Clank, or say "${voice.wake_phrase}"`);
    openEar();
  })
  .catch(() => {});

// ---- The tablet's other apps ----
//
// Inside Clank's Android app the page is given window.ClankShell, which can
// list the tablet's apps and open them. The server passes Clank's requests
// here; a display in an ordinary browser has no shell and stays silent, so
// the server learns nothing answered. Where the app's own service is running
// the server asks that instead, and the page is not involved: Android keeps
// the service going while another app is in front, which it does not promise
// this page.

// The answer when the installed app is older than the ability asked for.
const OLD_SHELL = "update";

// The apps Clank can name on a phone. A page cannot see which are installed.
// `scheme` is given only where it is known to open the app; `hosts` are the
// web addresses the app takes as its own; `search` is the path of its
// results for a search, under either.
const PHONE_APPS = [
  { name: "Netflix", home: "https://www.netflix.com/", scheme: "nflx://www.netflix.com/", hosts: ["netflix.com"], search: "search?q=" },
  { name: "YouTube", home: "https://www.youtube.com/", scheme: "youtube://www.youtube.com/", hosts: ["youtube.com", "youtu.be"], search: "results?search_query=" },
  { name: "Spotify", home: "https://open.spotify.com/", scheme: "spotify://", hosts: ["open.spotify.com"], search: "search/" },
  { name: "Maps", home: "https://maps.apple.com/", scheme: "maps://", hosts: ["maps.apple.com"], search: "?q=" },
  { name: "Google Maps", home: "https://www.google.com/maps", hosts: ["google.com/maps", "maps.google.com"], search: "/search/?api=1&query=" },
  { name: "Hulu", home: "https://www.hulu.com/", hosts: ["hulu.com"], search: "search?q=" },
  { name: "Disney+", home: "https://www.disneyplus.com/", hosts: ["disneyplus.com"], search: "search?q=" },
  { name: "Prime Video", home: "https://www.primevideo.com/", hosts: ["primevideo.com", "amazon.com/gp/video"], search: "search?phrase=" },
  { name: "Max", home: "https://play.max.com/", hosts: ["max.com"], search: "search?q=" },
  { name: "Peacock", home: "https://www.peacocktv.com/", hosts: ["peacocktv.com"] },
  { name: "Paramount+", home: "https://www.paramountplus.com/", hosts: ["paramountplus.com"], search: "search/?q=" },
  { name: "Apple TV", home: "https://tv.apple.com/", hosts: ["tv.apple.com"], search: "search?term=" },
  { name: "YouTube TV", home: "https://tv.youtube.com/", hosts: ["tv.youtube.com"] },
  { name: "ESPN", home: "https://www.espn.com/watch/", hosts: ["espn.com"] },
  { name: "YouTube Music", home: "https://music.youtube.com/", hosts: ["music.youtube.com"], search: "search?q=" },
  { name: "Apple Music", home: "https://music.apple.com/", hosts: ["music.apple.com"], search: "search?term=" },
];

function phoneApp(name) {
  return PHONE_APPS.find((app) => app.name.toLowerCase() === String(name).toLowerCase());
}

// The apps that take this web address as their own, most particular first.
function phoneAppsFor(url) {
  let where;
  try {
    const parsed = new URL(url);
    where = parsed.hostname.replace(/^www\./, "") + parsed.pathname;
  } catch {
    return [];
  }
  const host = where.split("/")[0];
  return PHONE_APPS.filter((app) =>
    app.hosts.some((own) => (own.includes("/") ? where.startsWith(own) : host === own || host.endsWith(`.${own}`))),
  ).sort((a, b) => Math.max(...b.hosts.map((own) => own.length)) - Math.max(...a.hosts.map((own) => own.length)));
}

// The same place under the app's own scheme, where it has one.
function inScheme(app, url) {
  if (!app?.scheme) return "";
  if (url === app.home) return app.scheme;
  const parsed = new URL(url);
  return app.scheme + (parsed.pathname + parsed.search).replace(/^\//, "");
}

const outside = document.getElementById("outside");
const outsideLink = document.getElementById("outside-go");
let outsideTimer = null;

function hideOutside() {
  clearTimeout(outsideTimer);
  outside.hidden = true;
}

document.getElementById("outside-close").addEventListener("click", hideOutside);
// A tap on it has done its work once the phone has gone to the app.
outsideLink.addEventListener("click", () => setTimeout(hideOutside, 500));

// Go to an address outside the display: by the app's scheme at once where
// one is known, and otherwise, or when the phone is still here a moment
// later, by a button a finger can tap. Answers true once the phone has left
// for the app, and "tap" when the button is waiting.
function openOnPhone(url, app) {
  return new Promise((resolve) => {
    const direct = inScheme(app, url);
    const offer = () => {
      document.getElementById("outside-name").textContent = app ? `Open ${app.name}` : "Open the link";
      outsideLink.href = url;
      outside.hidden = false;
      clearTimeout(outsideTimer);
      outsideTimer = setTimeout(hideOutside, 120000);
      resolve("tap");
    };
    if (!direct) return offer();
    const left = () => document.visibilityState === "hidden";
    const gone = () => {
      if (!left()) return;
      clearTimeout(waiting);
      document.removeEventListener("visibilitychange", gone);
      resolve(true);
    };
    const waiting = setTimeout(() => {
      document.removeEventListener("visibilitychange", gone);
      if (left()) resolve(true);
      else offer();
    }, 2500);
    document.addEventListener("visibilitychange", gone);
    location.href = direct;
  });
}

// What a phone's page does with a request from Clank about its other apps.
async function answerOnPhone(message) {
  if (message.action === "list_apps") return PHONE_APPS.map((app) => ({ name: app.name, package: app.name }));
  if (message.action === "link_apps") return phoneAppsFor(String(message.url ?? "")).map((app) => app.name);
  if (message.action === "open_app") {
    const app = phoneApp(message.package);
    return app ? openOnPhone(app.home, app) : false;
  }
  if (message.action === "open_link") {
    const url = String(message.url ?? "");
    if (!/^https:\/\//.test(url)) return false;
    return openOnPhone(url, phoneApp(message.package) ?? phoneAppsFor(url)[0]);
  }
  if (message.action === "search_app") {
    const app = phoneApp(message.package);
    if (!app?.search) return false;
    const home = app.home.replace(/\/$/, "");
    const path = app.search.startsWith("/") || app.search.startsWith("?") ? app.search : `/${app.search}`;
    return openOnPhone(home + path + encodeURIComponent(String(message.query ?? "")), app);
  }
  return null;
}

function sendShellAnswer(id, result) {
  fetch("/api/shell/answer", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, result }),
  }).catch(() => {});
}

function answerShell(message) {
  const shell = window.ClankShell;
  if (!shell && ON_PHONE) {
    answerOnPhone(message)
      .catch((error) => {
        reportProblem(`phone ${message.action} failed: ${error.message}`);
        return null;
      })
      .then((result) => sendShellAnswer(message.id, result));
    return;
  }
  if (!shell) return;
  let result = null;
  try {
    if (message.action === "list_apps") result = JSON.parse(shell.listApps());
    if (message.action === "open_app") result = shell.openApp(String(message.package ?? ""));
    if (message.action === "open_link") {
      const url = String(message.url ?? "");
      if (!message.package) result = shell.openLink(url);
      else result = shell.openLinkIn ? shell.openLinkIn(url, String(message.package)) : OLD_SHELL;
    }
    if (message.action === "link_apps") result = shell.linkApps ? JSON.parse(shell.linkApps(String(message.url ?? ""))) : OLD_SHELL;
    if (message.action === "search_app") {
      result = shell.searchApp ? shell.searchApp(String(message.package ?? ""), String(message.query ?? "")) : OLD_SHELL;
    }
  } catch (error) {
    reportProblem(`shell ${message.action} failed: ${error.message}`);
  }
  sendShellAnswer(message.id, result);
}

// ---- Sleep mode and the photo screensaver ----
//
// Both are this display's own, kept in its browser, and set from a dashboard
// (the family calendar's Sleep and Settings tabs). Sleep mode darkens the
// screen between two times of day, or at once when asked; a touch wakes it,
// and within its hours it goes back to sleep when left alone. The
// screensaver shows the photographs in the server's photo folder once the
// display has not been touched for a while. A touch, Clank being spoken to
// or an alarm ends either.

const rest = document.getElementById("rest");
const restPhoto = document.getElementById("rest-photo");
const restClock = document.getElementById("rest-clock");
const REST_KEY = "clank-rest";
const REST_CHECK_MS = 15 * 1000;
const RESLEEP_MS = 2 * 60 * 1000;
const PHOTO_MS = 20 * 1000;
const PHOTOS_CHECK_MS = 15 * 60 * 1000;
const restClockTime = new Intl.DateTimeFormat([], { hour: "numeric", minute: "2-digit" });
const restClockDate = new Intl.DateTimeFormat([], { weekday: "long", month: "long", day: "numeric" });
let restSettings = readRest();
let restMode = null;
let restPhotos = [];
let restPhotoAt = 0;
let restPhotoTimer = null;
// Asked to sleep now, by hand: until the next touch.
let sleepAsked = false;

// The settings as they may be: switches, two times of day, and one to ten
// minutes before the photographs come on.
function restFrom(given) {
  const time = (value, otherwise) => (/^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : otherwise);
  return {
    sleep: { on: given?.sleep?.on === true, from: time(given?.sleep?.from, "22:00"), to: time(given?.sleep?.to, "06:30") },
    saver: { on: given?.saver?.on === true, after: Math.min(10, Math.max(1, Math.round(Number(given?.saver?.after)) || 5)) },
  };
}

function readRest() {
  try {
    return restFrom(JSON.parse(localStorage.getItem(REST_KEY)));
  } catch {
    return restFrom(null);
  }
}

function keepRest(given) {
  restSettings = restFrom(given);
  try {
    localStorage.setItem(REST_KEY, JSON.stringify(restSettings));
  } catch {
    // A browser that keeps nothing: the settings last until the page is closed.
  }
  checkRest();
}

function inSleepHours() {
  if (!restSettings.sleep.on) return false;
  const now = new Date().getHours() * 60 + new Date().getMinutes();
  const [from, to] = [restSettings.sleep.from, restSettings.sleep.to].map((time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3)));
  return from <= to ? from <= now && now < to : now >= from || now < to;
}

function nextRestPhoto() {
  if (!restPhotos.length) return;
  restPhoto.src = `/api/photos/${encodeURIComponent(restPhotos[restPhotoAt % restPhotos.length])}`;
  restPhotoAt += 1;
  restClock.textContent = `${restClockTime.format(new Date())}\n${restClockDate.format(new Date())}`;
}

function showRest(mode) {
  if (restMode === mode) return;
  restMode = mode;
  rest.hidden = !mode;
  rest.dataset.mode = mode ?? "";
  // In the tablet's app, asleep also turns the screen's own light right down.
  window.ClankShell?.asleep?.(mode === "sleep");
  clearInterval(restPhotoTimer);
  if (mode === "photos") {
    nextRestPhoto();
    restPhotoTimer = setInterval(nextRestPhoto, PHOTO_MS);
  }
}

function checkRest() {
  const busy = talkButton.dataset.state !== "idle" || ringing.length > 0;
  const idle = Date.now() - lastTouch;
  if (busy) return showRest(null);
  if (sleepAsked || (inSleepHours() && idle >= RESLEEP_MS)) return showRest("sleep");
  if (restSettings.saver.on && restPhotos.length && idle >= restSettings.saver.after * 60 * 1000) return showRest("photos");
  showRest(null);
}

async function findRestPhotos() {
  try {
    const found = (await (await fetch("/api/photos")).json()).photos;
    if (Array.isArray(found)) restPhotos = found;
  } catch {
    // Out of reach of the server: keep the ones known.
  }
}

// The touch that wakes the display does nothing else: the dark screen stays
// under the finger until it lifts, so the tap cannot fall through to
// whatever is behind it.
rest.addEventListener("click", (event) => {
  event.preventDefault();
  event.stopPropagation();
  sleepAsked = false;
  lastTouch = Date.now();
  checkRest();
});

findRestPhotos();
setInterval(findRestPhotos, PHOTOS_CHECK_MS);
setInterval(checkRest, REST_CHECK_MS);

// ---- Dimming after dark ----
//
// The server says when it is dark where the display is, and how far to dim.
// A veil is laid over the display then, and lifted for a while by a touch, by
// talking to Clank or by an alarm, so it never has to be read through.

const veil = document.getElementById("veil");
const DIM_CHECK_MS = 5 * 60 * 1000;
const DIM_LIFT_MS = 2 * 60 * 1000;
let dimTo = 0;
let liftedUntil = 0;
let liftTimer = null;

function showDim() {
  const busy = talkButton.dataset.state !== "idle" || ringing.length > 0;
  // Clank being spoken to, or an alarm, wakes a sleeping display as well.
  if (busy && restMode) checkRest();
  const dimmed = dimTo > 0 && !busy && Date.now() >= liftedUntil;
  veil.hidden = !dimmed;
  veil.style.opacity = dimmed ? String(dimTo) : "";
  nightDimmed = dimmed;
  showFace();
}

// Any touch, on the shell or inside a dashboard, brings the brightness back.
function liftDim() {
  if (!dimTo) return;
  liftedUntil = Date.now() + DIM_LIFT_MS;
  clearTimeout(liftTimer);
  liftTimer = setTimeout(showDim, DIM_LIFT_MS + 100);
  showDim();
}

async function checkDim() {
  try {
    const ambient = await (await fetch("/api/ambient")).json();
    dimTo = ambient.night ? Number(ambient.dim) || 0 : 0;
  } catch {
    // Out of reach of the server: stay as we are.
  }
  showDim();
}

checkDim();
setInterval(checkDim, DIM_CHECK_MS);

// ---- Alarms and timers ----
//
// The server keeps them and says when one is ringing; this display makes the
// noise and offers Stop and Snooze. Clank can silence one too, so the noise
// pauses whenever he is listening or talking.

const alarmPanel = document.getElementById("alarm");
const alarmSound = new Audio();
alarmSound.loop = true;
let ringing = [];

// Two short notes and a rest, as a WAV file that loops.
function alarmClip() {
  const sampleRate = 22050;
  const samples = sampleRate;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let index = 0; index < samples; index++) {
    const seconds = index / sampleRate;
    const note = seconds < 0.18 ? 880 : seconds >= 0.26 && seconds < 0.44 ? 1175 : 0;
    const within = seconds < 0.18 ? seconds : seconds - 0.26;
    // Each note fades in and out so that it does not click.
    const shape = note ? Math.min(1, within / 0.01, (0.18 - within) / 0.03) : 0;
    view.setInt16(44 + index * 2, Math.sin(2 * Math.PI * note * seconds) * shape * 0.6 * 32767, true);
  }
  return URL.createObjectURL(new Blob([view], { type: "audio/wav" }));
}

alarmSound.src = alarmClip();

// A reminder asks for less: two soft notes of a bell, a few times over, then
// again every few minutes for as long as nobody has seen it.
const CHIMES_AT_ONCE = 3;
const CHIME_REST_MS = 5 * 60 * 1000;
const chimeSound = new Audio();
let chimeTimer = 0;
let chimed = 0;

function chimeClip() {
  const sampleRate = 22050;
  const samples = Math.round(sampleRate * 2.6);
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const text = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  text(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, samples * 2, true);
  // A struck bar: the note, and two overtones that die away sooner.
  const struck = (seconds, note) =>
    seconds < 0 ? 0 : Math.min(1, seconds / 0.004) * [[1, 1, 2.2], [2.76, 0.35, 5], [5.4, 0.12, 9]].reduce((sum, [times, loud, fade]) => sum + loud * Math.exp(-fade * seconds) * Math.sin(2 * Math.PI * note * times * seconds), 0);
  for (let index = 0; index < samples; index++) {
    const seconds = index / sampleRate;
    const wave = struck(seconds, 784) + struck(seconds - 0.32, 1047);
    view.setInt16(44 + index * 2, Math.max(-1, Math.min(1, wave * 0.45)) * 32767, true);
  }
  return URL.createObjectURL(new Blob([view], { type: "audio/wav" }));
}

chimeSound.src = chimeClip();

function chime(wanted) {
  if (!wanted) {
    clearTimeout(chimeTimer);
    chimeTimer = 0;
    chimed = 0;
    return;
  }
  if (chimeTimer) return;
  const strike = () => {
    if (!["listening", "thinking", "speaking"].includes(talkButton.dataset.state)) {
      chimeSound.play().catch((error) => reportProblem(`chime refused: ${error.name}: ${error.message}`));
      chimed += 1;
    }
    chimeTimer = setTimeout(strike, chimed % CHIMES_AT_ONCE ? 3600 : CHIME_REST_MS);
  };
  strike();
}

function soundAlarm() {
  const quietFor = ["listening", "thinking", "speaking"].includes(talkButton.dataset.state);
  const loud = ringing.some((alarm) => alarm.kind !== "reminder");
  chime(ringing.length > 0 && !loud);
  if (loud && !quietFor) {
    if (alarmSound.paused) alarmSound.play().catch((error) => reportProblem(`alarm sound refused: ${error.name}: ${error.message}`));
  } else {
    alarmSound.pause();
  }
}

function showAlarms(alarms) {
  ringing = alarms.filter((alarm) => alarm.ringing);
  alarmPanel.hidden = !ringing.length;
  showDim();
  if (ringing.length) {
    const first = ringing.find((alarm) => alarm.kind !== "reminder") ?? ringing[0];
    const asks = first.kind === "reminder";
    alarmPanel.dataset.kind = first.kind;
    document.getElementById("alarm-snooze").textContent = asks ? "In 10 minutes" : "Snooze 9 minutes";
    document.getElementById("alarm-stop").textContent = asks ? "Done" : "Stop";
    document.getElementById("alarm-kind").textContent = first.kind === "timer" ? "Timer" : `${asks ? "Reminder" : "Alarm"} · ${first.when}`;
    document.getElementById("alarm-label").textContent = first.label || (asks ? "Something to do" : first.kind === "timer" ? "Time is up" : "Wake up");
  }
  soundAlarm();
}

function stopAlarms(snoozeMinutes) {
  alarmSound.pause();
  alarmPanel.hidden = true;
  fetch("/api/alarms/stop", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ snooze_minutes: snoozeMinutes }),
  }).catch(() => {});
}

document.getElementById("alarm-stop").addEventListener("click", () => stopAlarms(0));
document.getElementById("alarm-snooze").addEventListener("click", () => stopAlarms(alarmPanel.dataset.kind === "reminder" ? 10 : 9));
// The talk button's colour is the sign that Clank is listening or talking.
new MutationObserver(() => {
  soundAlarm();
  // Clank being spoken to, or answering, lifts the night dimming too.
  if (talkButton.dataset.state !== "idle") liftDim();
  showDim();
}).observe(talkButton, { attributes: true, attributeFilter: ["data-state"] });

// ---- Restart button ----
//
// Changes to the server's code or config (by Clank, or by hand) wait until a
// person presses this. The server tries the new version first and refuses to
// restart into one that would not start.

// ---- Alerts ----
//
// A dashboard can ask to be told about: a service going down, a meeting
// coming up (see desk_display/alerts.py). The server watches and says when
// one is raised and how loudly. A mark is a ring on the dashboard's dot until
// somebody looks at it. A banner is a line across the top as well, and a tap
// on it goes there. A switch also brings the dashboard into view, but only
// when nobody is using the display, and gives the place back afterwards
// unless somebody touches it. In use, a switch is only a banner.

const alertBanner = document.getElementById("alert");
const IDLE_AFTER_MS = 2 * 60000;
const BANNER_MS = 20000;
const SWITCH_STAYS_MS = 90000;
let lastTouch = Date.now();
let openAlerts = [];
let bannerFor = null;
let bannerTimer = null;
// Where the display was before an alert took it elsewhere, and the timer
// that takes it back.
let cameFrom = null;
let returnTimer = null;

function inUse() {
  const busy = !turnComplete || talkButton.dataset.state !== "idle" || ringing.length > 0 || !panel.hidden;
  return busy || Date.now() - lastTouch < IDLE_AFTER_MS;
}

function markDots() {
  for (const [name, entry] of entries) {
    const marked = name !== current && openAlerts.some((alert) => alert.dashboard === name);
    if (marked) entry.dot.dataset.alert = "";
    else delete entry.dot.dataset.alert;
    entry.dot.toggleAttribute("data-news", name !== current && hasNews(name));
  }
  // Something to see in a dashboard of another group marks the groups button.
  groupButton.toggleAttribute("data-alert", openAlerts.some((alert) => !order.includes(alert.dashboard)));
  groupButton.toggleAttribute("data-news", Boolean(freeTime?.news.some((name) => !order.includes(name))));
}

// Somebody looking at a dashboard has seen what it had to say. The display
// arriving there by itself is not somebody looking.
function alertsLookedAt() {
  const looking = document.visibilityState === "visible" && Date.now() - lastTouch < IDLE_AFTER_MS;
  if (!looking || !openAlerts.some((alert) => alert.dashboard === current)) return;
  openAlerts = openAlerts.filter((alert) => alert.dashboard !== current);
  fetch("/api/alerts/seen", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ dashboard: current }),
  }).catch(() => {});
}

function touched() {
  lastTouch = Date.now();
  keepOpen();
  // A touch after the display switched by itself means it is wanted here.
  clearTimeout(returnTimer);
  cameFrom = null;
  alertsLookedAt();
  if (hasNews(current) && !newsTimer) newsLookedAt();
}

function goToAlert(alert) {
  if (!entries.has(alert.dashboard)) return;
  show(alert.dashboard, true);
  const frame = entries.get(alert.dashboard).frame.contentWindow;
  if (alert.tab || alert.widget) frame?.postMessage({ type: "arrive", tab: alert.tab, widget: alert.widget }, location.origin);
}

function hideBanner() {
  clearTimeout(bannerTimer);
  alertBanner.hidden = true;
  bannerFor = null;
}

function showBanner(alert) {
  bannerFor = alert;
  document.getElementById("alert-where").textContent = alert.dashboard_title;
  document.getElementById("alert-text").textContent = alert.text;
  alertBanner.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(hideBanner, BANNER_MS);
}

document.getElementById("alert-go").addEventListener("click", () => {
  const alert = bannerFor;
  hideBanner();
  if (alert) goToAlert(alert);
});
document.getElementById("alert-close").addEventListener("click", hideBanner);

function takeAlerts(message) {
  openAlerts = Array.isArray(message.open) ? message.open : [];
  const alert = message.raised;
  if (alert && alert.do !== "mark" && alert.do !== "off") {
    // One shown as a sample, because somebody asked to see it, shows in full.
    const free = alert.sample || !inUse();
    if (alert.dashboard !== current || !free) showBanner(alert);
    if (alert.do === "switch" && free && alert.dashboard !== current && entries.has(alert.dashboard)) {
      liftDim();
      const from = cameFrom ?? current;
      goToAlert(alert);
      cameFrom = from;
      clearTimeout(returnTimer);
      returnTimer = setTimeout(() => {
        if (cameFrom && entries.has(cameFrom)) show(cameFrom, true);
        // The widget the alert filled the screen with is put back too.
        if (alert.widget) entries.get(alert.dashboard)?.frame.contentWindow?.postMessage({ type: "maximize", id: null }, location.origin);
        cameFrom = null;
      }, SWITCH_STAYS_MS);
    }
  }
  markDots();
  alertsLookedAt();
}

const RESTART_LABEL = "Restart to apply changes";
const restartButton = document.getElementById("restart");

function showRestart(needed) {
  restartButton.hidden = !needed;
  if (needed && !restartButton.disabled) restartButton.textContent = RESTART_LABEL;
}

restartButton.addEventListener("click", async () => {
  restartButton.disabled = true;
  restartButton.textContent = "Checking…";
  try {
    const response = await fetch("/api/restart", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error ?? "The restart was refused.");
    // The connection drops and comes back; the button goes when the new server says so.
    restartButton.textContent = "Restarting…";
    setTimeout(() => (restartButton.disabled = false), 8000);
  } catch (error) {
    restartButton.disabled = false;
    restartButton.textContent = RESTART_LABEL;
    showNotice(`Not restarted. ${error.message}`);
    lingerThenClose();
  }
});

let retryDelay = 500;
let shellVersion = null;
let boardVersion = null;
// Loading a dozen dashboards at the same moment would stall a tablet, so the
// one in view goes first and the rest follow, nearest first, this far apart.
const BOARD_RELOAD_GAP_MS = 400;

// The loads still to come of the last call, so that a second call (the look
// changed again before the first had gone round) replaces them and does not
// add a whole second round on top: a tablet asked to load every dashboard
// several times over stalls, and has lost its connections doing it.
let boardReloads = [];

function reloadBoards(version) {
  boardReloads.forEach(clearTimeout);
  boardReloads = [];
  const here = allOrder.indexOf(current);
  const names = [...allOrder].sort((a, b) => Math.abs(allOrder.indexOf(a) - here) - Math.abs(allOrder.indexOf(b) - here));
  names.forEach((name, turn) => {
    const later = setTimeout(() => {
      const entry = entries.get(name);
      if (!entry) return;
      if (entry.kind !== "layout") {
        entry.frame.src = `/dashboards/${encodeURIComponent(name)}?v=${entry.version}&c=${version}`;
        return;
      }
      // Put back as it was: the widget filling the screen and the tab in view.
      const where = entry.frame.contentWindow?.clankBoard?.where() ?? {};
      const query = new URLSearchParams({ name, c: version });
      if (askedTheme) query.set("theme", askedTheme);
      if (where.widget) query.set("widget", where.widget);
      if (where.tab) query.set("tab", where.tab);
      entry.frame.src = `/board?${query}`;
    }, turn * BOARD_RELOAD_GAP_MS);
    boardReloads.push(later);
  });
}

// When the server we are talking to started; a different value means it restarted.
let serverStarted = null;

// How long the slide to another dashboard, and its loading, are waited for.
const ARRIVE_MOST_MS = 6000;

// Clank's eyes and hand: what he asks goes to the dashboard in view, which
// answers the server itself. One he may not see (`closed`) is neither looked
// at nor touched.
async function takeHand(message) {
  if (document.visibilityState !== "visible") return;
  const answer = (said, ok = false) =>
    fetch("/api/hand/answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: message.id, result: { ok, said, dashboard: current } }),
    }).catch(() => {});
  if (message.step.do === "dashboard") {
    const { name } = message.step;
    if (message.closed.includes(name) || !entries.has(name)) return answer("That dashboard is not on this display.");
    show(name, true);
    // There once the slide has ended, which passes over the ones between,
    // and the dashboard has loaded.
    const { frame } = entries.get(name);
    const there = () => current === name && Math.abs(track.scrollLeft - frame.offsetLeft) < 4 && frame.contentWindow?.clankBoard;
    for (const until = Date.now() + ARRIVE_MOST_MS; !there() && Date.now() < until; ) await new Promise((done) => setTimeout(done, 80));
    return answer(`Went to the dashboard ${titleOf(name)}.`, true);
  }
  if (message.closed.includes(current)) return answer("The dashboard on screen is locked, and closed to you.");
  const frame = entries.get(current)?.frame.contentWindow;
  if (!frame?.clankBoard) return answer("What is on screen is a free-form page, or is still loading: look at screen.png.");
  frame.postMessage(message, location.origin);
}

// The server sends a beat every few seconds. A connection that has gone quiet
// for this long is dead without having said so (it happens when the server
// restarts behind Tailscale: the tablet once sat on such a connection for
// good, never hearing of new dashboards), so it is dropped and made again.
const QUIET_TOO_LONG_MS = 60000;
let liveSocket = null;
let lastHeard = Date.now();

setInterval(() => {
  if (!liveSocket || Date.now() - lastHeard < QUIET_TOO_LONG_MS) return;
  const dead = liveSocket;
  liveSocket = null;
  dead.close();
  status.hidden = false;
  connect();
}, 10000);

function connect() {
  const scheme = location.protocol === "https:" ? "wss" : "ws";
  const socket = new WebSocket(`${scheme}://${location.host}/ws?shell=${shellKind()}`);
  liveSocket = socket;
  lastHeard = Date.now();
  socket.addEventListener("open", () => {
    status.hidden = true;
    retryDelay = 500;
    connected = true;
    showReady();
  });
  socket.addEventListener("message", (event) => {
    lastHeard = Date.now();
    const message = JSON.parse(event.data);
    // Clank asked for a dashboard to be brought into view.
    if (message.type === "show") {
      if (entries.has(message.name)) show(message.name, true);
      else pendingShow = message.name;
      // And for one widget to fill the screen, or for none to.
      const frame = entries.get(message.name)?.frame.contentWindow;
      frame?.postMessage({ type: "arrive", tab: message.tab, values: message.values }, location.origin);
      frame?.postMessage({ type: "maximize", id: message.widget ?? null }, location.origin);
      return;
    }
    // Clank was asked for a closer look at a graph: the dashboard it is on
    // answers (zoomAsked in board.js).
    if (message.type === "zoom") {
      if (!entries.has(message.name)) return;
      if (message.widget) show(message.name, true);
      entries.get(message.name).frame.contentWindow?.postMessage(message, location.origin);
      return;
    }
    // Clank looks at the dashboard in view, or does something on it (hands.js).
    if (message.type === "hand") return takeHand(message);
    if (message.type === "alarms") {
      Clocks.show(message);
      return showAlarms(message.alarms);
    }
    if (message.type === "alerts") return takeAlerts(message);
    if (message.type === "own-time") return takeFreeTime(message);
    if (message.type === "voice") return takeVoiceReady(message);
    // A source has new data: every dashboard that shows it should hear at once.
    if (message.type === "source") {
      for (const entry of entries.values()) entry.frame.contentWindow?.postMessage(message, location.origin);
      return;
    }
    if (message.type === "shell") return answerShell(message);
    if (message.type !== "dashboards") return;
    // The client's own files changed on the server: load the new ones.
    // The shell's own files changed, or the server restarted: the whole
    // display loads again, once Clank has finished speaking.
    const changed =
      (shellVersion && message.shell_version !== shellVersion) ||
      (serverStarted && message.server_started !== serverStarted);
    if (changed) {
      if (turnComplete && talkButton.dataset.state === "idle") return location.reload();
      reloadWaiting = true;
    } else if (boardVersion && message.board_version !== boardVersion) {
      // Only the dashboards' files changed (a widget, the board, the kit):
      // the dashboards load again at once, and nothing else is disturbed, so
      // a change Clank makes is on screen while he is still talking about it.
      reloadBoards(message.board_version);
    }
    if (!changed && message.theme) wearTheme(message.theme);
    takeBrain(message);
    shellVersion = message.shell_version;
    boardVersion = message.board_version;
    serverStarted = message.server_started;
    showRestart(message.restart_needed);
    applyDashboards(message.dashboards, message.groups);
  });
  socket.addEventListener("close", () => {
    // One already given up on has had its place taken.
    if (socket !== liveSocket) return;
    status.hidden = false;
    connected = false;
    showReady();
    setTimeout(connect, retryDelay);
    retryDelay = Math.min(retryDelay * 2, 10000);
  });
}

connect();
