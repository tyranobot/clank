// Clank's eyes and hand on a dashboard.
//
// Asked to look, he is told what is on screen the way a person would read it:
// line by line, what is in view apart from what has to be scrolled to, and
// everything that answers a tap with a number. Asked to do something, he
// opens a widget, presses, types in a field, scrolls and goes back, on the
// real display in front of the person, who sees where he pressed.
//
// He may go anywhere and change nothing. While a press of his is being acted
// on, whatever a widget would save, send, hand to an outside service or open
// outside the display is refused, here and by the server (see handOn). Only a
// person's finger does those; Clank has tools of his own for what he may do.
//
// What is asked and what is answered goes by way of the server: hand() in
// desk_display/server.py, and the look_at_screen and use_screen tools.

// How long after a press of his what follows from it counts as his doing. A
// finger on the screen ends it at once.
const HAND_HOLDS_MS = 8000;
// What is said of the whole screen, of one tile on it, and of one thing to press.
const LOOK_TEXT = 8000;
const TILE_TEXT = 700;
const LABEL_TEXT = 140;
const LOOKED_NODES = 6000;
// How long the page is given to finish drawing after something was done.
const SETTLE_MOST_MS = 5000;
const SETTLE_CLOCKS_MS = 1500;
const SCROLL_STEP = 0.85;

let handUntil = 0;
// What was refused since his last press, if anything.
let handRefused = false;
// Requests to the server that have not come back.
let fetching = 0;

function handOn() {
  return Date.now() < handUntil;
}

function refuseHand() {
  handRefused = true;
}

for (const kind of ["pointerdown", "keydown"]) {
  window.addEventListener(kind, (event) => event.isTrusted && (handUntil = 0), true);
}

// The board's own way to the server, for what it does whoever is at it.
const ownFetch = window.fetch.bind(window);
// Reports about the page itself, which change nothing of the person's.
const HAND_MAY_SEND = /^\/api\/(screen|checks|zoom|hand|client-log|pace)\b/;
const HAND_MAY_ASK = /^\/api\/data\/[^/]+\/actions\/[^/]+$/;

// Every request a widget makes goes through here. While the hand is Clank's,
// one that would change something is answered as the server would refuse it. A
// source's action goes on, marked as his: the server lets through the ones
// that only look something up.
window.fetch = async (input, options = {}) => {
  let send = options;
  if (handOn() && !/^(GET|HEAD)$/i.test(options.method ?? input?.method ?? "GET")) {
    const { pathname } = new URL(input?.url ?? input, location.href);
    if (HAND_MAY_ASK.test(pathname)) {
      send = { ...options, headers: { ...options.headers, "X-Clank-Hand": "1" } };
    } else if (!HAND_MAY_SEND.test(pathname)) {
      refuseHand();
      return new Response(JSON.stringify({ error: "Only a person's tap does that" }), { status: 403, headers: { "Content-Type": "application/json" } });
    }
  }
  fetching += 1;
  try {
    const response = await ownFetch(input, send);
    if (send !== options && response.status === 403) refuseHand();
    return response;
  } finally {
    fetching -= 1;
  }
};

// ---- Reading ----

function tidy(text) {
  return text.replace(/\s+/g, " ").replace(/ ([°%,.:;!?)])/g, "$1").trim();
}

function isDrawn(node) {
  return !node.checkVisibility || node.checkVisibility({ visibilityProperty: true });
}

// What one element says by itself, if it speaks for everything inside it: a
// rolling number (which keeps its digits where innerText cannot see them), or
// a picture with a name.
function saidWhole(node) {
  if (node.localName === "number-flow") return node.said ?? node.textContent;
  if (node.getAttribute("role") === "img" || node.localName === "img") return node.getAttribute("aria-label") ?? node.getAttribute("alt") ?? "";
  return null;
}

// The words in a node, in order, up to about `limit` letters. What a widget
// marks data-unreported (the whole of an email, say) is left out, here and in
// everything below.
function wordsIn(root, limit = Infinity) {
  let said = "";
  const visit = (node) => {
    if (said.length > limit) return;
    if (node.nodeType === Node.TEXT_NODE) {
      said += ` ${node.data}`;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || node.dataset?.unreported !== undefined || /^(style|script)$/.test(node.localName) || !isDrawn(node)) return;
    const whole = saidWhole(node);
    if (whole !== null) said += ` ${whole}`;
    else node.childNodes.forEach(visit);
  };
  if (root) visit(root);
  return tidy(said).slice(0, limit);
}

// What stands in for words a widget keeps from him, so that he does not take
// the page for empty.
const UNREPORTED = "[text the person can read here and you are not shown, for their privacy]";

const PRESSABLE = "button, a[href], [role=button], summary";
const FIELD = "input, textarea, select";

function labelOf(node) {
  const said = node.getAttribute("aria-label") || wordsIn(node, LABEL_TEXT) || node.title || node.getAttribute("placeholder") || node.closest("label")?.textContent || node.name || "";
  return tidy(said).slice(0, LABEL_TEXT);
}

function stateOf(node) {
  const states = [];
  if (["aria-pressed", "aria-selected", "aria-checked"].some((name) => node.getAttribute(name) === "true") || node.checked) states.push("picked");
  if (node.disabled) states.push("off");
  if (node.matches("a[href]")) states.push("a web link");
  return states.length ? ` (${states.join(", ")})` : "";
}

function fieldWords(node) {
  if (node.type === "password") return "a password";
  if (node.localName !== "select") return node.value ? `"${node.value.slice(0, 80)}"` : "empty";
  const options = [...node.options].map((option) => option.text.trim());
  return `"${node.selectedOptions[0]?.text.trim() ?? ""}" of ${options.slice(0, 20).join(", ")}${options.length > 20 ? ` and ${options.length - 20} more` : ""}`;
}

function graphWords(node) {
  try {
    const { covers, shows } = node.zoomer.state();
    return `[graph ${node.zoomer.name() || "with no name"}: covers ${covers}${shows ? `, zoomed to ${shows}` : ""}]`;
  } catch {
    return "[graph]";
  }
}

const GRAPH = ".kit-chart, .graph-plot, .kit-map, .graph-sheet-picture";

function overlap(one, other) {
  return {
    left: Math.max(one.left, other.left),
    top: Math.max(one.top, other.top),
    right: Math.min(one.right, other.right),
    bottom: Math.min(one.bottom, other.bottom),
  };
}

// Where something is, against the part of the screen it can be seen through.
function whereabouts(box, seen) {
  const [across, down] = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
  if (down < seen.top) return "above";
  if (down > seen.bottom) return "below";
  return across < seen.left || across > seen.right ? "beside" : "view";
}

// Everything a page says, in order: words with where they are, and what
// answers a tap. `answers` says which of what could be pressed is to be
// offered; the rest is read as words.
function piecesOf(root, answers = () => true) {
  const pieces = [];
  let looked = 0;
  const range = document.createRange();
  const visit = (node, seen) => {
    if (++looked > LOOKED_NODES) return;
    if (node.nodeType === Node.TEXT_NODE) {
      if (!node.data.trim()) return;
      range.selectNodeContents(node);
      const box = range.getBoundingClientRect();
      if (box.width || box.height) pieces.push({ text: tidy(node.data), box, where: whereabouts(box, seen), near: node.parentElement });
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE || /^(style|script)$/.test(node.localName) || !isDrawn(node)) return;
    const box = node.getBoundingClientRect();
    const piece = { box, where: whereabouts(box, seen), near: node };
    if (node.dataset?.unreported !== undefined) return void pieces.push({ ...piece, text: UNREPORTED });
    if (node.matches(FIELD) && node.type !== "hidden") return void pieces.push({ ...piece, node, field: true, label: labelOf(node) });
    if (node.matches(PRESSABLE) && answers(node)) return void pieces.push({ ...piece, node, label: labelOf(node) });
    if (node.matches(GRAPH) && node.zoomer) return void pieces.push({ ...piece, text: graphWords(node) });
    const whole = saidWhole(node);
    if (whole !== null) return void (whole.trim() && pieces.push({ ...piece, text: tidy(whole) }));
    const style = getComputedStyle(node);
    const inside = style.overflowX === "visible" && style.overflowY === "visible" ? seen : overlap(seen, box);
    node.childNodes.forEach((child) => visit(child, inside));
  };
  let seen = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  for (let at = root.parentElement; at; at = at.parentElement) {
    if (getComputedStyle(at).overflowY !== "visible") seen = overlap(seen, at.getBoundingClientRect());
  }
  if (root) visit(root, seen);
  return pieces;
}

// ---- What he can press ----

// The things given a number by the last look: { node or press, label }.
let numbered = [];

function numberOf(item) {
  numbered.push(item);
  return numbered.length;
}

function pieceWords(piece) {
  if (piece.field) return `[${numberOf(piece)} field ${piece.label}: ${fieldWords(piece.node)}]`;
  if (piece.node) return `[${numberOf(piece)} ${piece.label || "no name"}${stateOf(piece.node)}]`;
  return piece.text;
}

// The pieces as lines: what stands side by side on screen is on one line.
function linesOf(pieces) {
  const lines = [];
  let line = null;
  for (const piece of pieces) {
    const { box, where } = piece;
    if (!line || where !== line.where || box.top > line.bottom - 3 || box.bottom < line.top + 3) {
      line = { where, top: box.top, bottom: box.bottom, words: [] };
      lines.push(line);
    }
    line.top = Math.min(line.top, box.top);
    line.bottom = Math.max(line.bottom, box.bottom);
    line.words.push(pieceWords(piece));
  }
  return lines.map(({ where, words }) => ({ where, text: tidy(words.join(" ")) }));
}

const PARTS = [
  ["view", "In view:"],
  ["below", "Further down, not in view until scrolled to:"],
  ["above", "Further up, scrolled past:"],
  ["beside", "Off to the side, not in view:"],
];

function pageWords(root) {
  const lines = linesOf(piecesOf(root));
  return PARTS.flatMap(([where, heading]) => {
    const there = lines.filter((line) => line.where === where);
    if (there.length) return [heading, ...there.map((line) => line.text)];
    return where === "view" ? ["In view: nothing with words in it."] : [];
  });
}

// The page on top, which is where a press lands: a sheet, a widget's page of
// detail, or a widget filling the screen. Null when the dashboard shows whole.
function topPage() {
  if (!byId("sheet").hidden) return { root: byId("sheet-content"), title: byId("sheet-title").textContent, close: closeSheet, form: byId("sheet").dataset.page === undefined };
  const instance = instances.get(maximizedId);
  if (!instance) return null;
  const page = instance.details.at(-1);
  return { root: page?.content ?? instance.body, title: page?.title ?? "", instance, close: page ? page.close : restoreWidget };
}

function nameOf(widget) {
  const instance = instances.get(widget.id);
  const heading = instance && !instance.title.hidden ? instance.title.textContent.trim() : "";
  return heading || widgetTypes.get(widget.type)?.title || widget.type;
}

function placeOf({ x, y, w, h }) {
  const [across, down] = [x + w / 2, y + h / 2];
  const column = w > COLUMNS * 0.75 ? "" : across < COLUMNS * 0.38 ? "left" : across > COLUMNS * 0.62 ? "right" : "middle";
  const row = h > ROWS * 0.75 ? "" : down < ROWS * 0.38 ? "top" : down > ROWS * 0.62 ? "bottom" : "center";
  return [row, column].filter(Boolean).join(" ") || "the whole grid";
}

// On a tile only its own buttons and fields work in place; a tap on anything
// else opens the widget, so that is read as words.
const inPlace = (node) => Boolean(node.closest(DIRECT_CONTROLS));

function tileWords(widget, limit) {
  const instance = instances.get(widget.id);
  const stacked = getComputedStyle(grid).display !== "grid";
  const text = instance ? linesOf(piecesOf(instance.body, inPlace)).map((line) => line.text).join(" / ") : "";
  const cut = text.length > limit ? `${text.slice(0, limit)} ... (more: look at this widget by itself)` : text || "nothing drawn yet";
  return `- ${nameOf(widget)} (widget ${widget.id}${stacked ? "" : `, ${placeOf(widget)}`}): ${cut}`;
}

function lookAround(only) {
  numbered = [];
  const said = [`Dashboard: ${layout.title} (${boardName}).`];
  if (tabList().length > 1) said.push(`Tabs: ${tabList().map((tab, at) => tab.title + (at === currentTab ? " (open)" : "")).join(", ")}.`);
  const values = Object.keys(layout.values ?? {}).map((topic) => `${topic} ${valueOf(topic)}`);
  if (values.length) said.push(`Picked here: ${values.join(", ")}.`);
  if (editing) said.push("The person is editing this dashboard: leave it alone until they are done.");
  const page = topPage();
  if (only) {
    const widget = widgetMeant(only);
    said.push(tileWords(widget, LOOK_TEXT));
  } else if (page) {
    if (page.instance) {
      const trail = page.instance.details.map((entry) => `"${entry.title}"`);
      said.push(`Filling the screen: ${nameOf(page.instance.widget)} (widget ${page.instance.widget.id})${trail.length ? `, with a page of detail open over it: ${trail.join(", then ")}` : ""}. "back" ${trail.length ? "closes that page" : "returns to the dashboard"}.`);
      for (const mark of page.instance.details.length ? [] : page.instance.kit.mapMarks()) {
        if (numbered.length >= 40) break;
        said.push(`On the map: [${numberOf(mark)} ${mark.label}]`);
      }
    } else said.push(`A page is open over the dashboard: "${page.title}". "back" closes it.`);
    said.push(...pageWords(page.root));
  } else {
    said.push("The whole dashboard is showing; opening a widget fills the screen with it and shows more.");
    const inOrder = [...shownWidgets()].sort((one, other) => one.y - other.y || one.x - other.x);
    said.push(...inOrder.map((widget) => tileWords(widget, TILE_TEXT)));
  }
  const text = said.join("\n");
  return text.length > LOOK_TEXT ? `${text.slice(0, LOOK_TEXT)}\n... (cut short here)` : text;
}

// ---- Finding what is meant ----

function plainly(text) {
  return String(text ?? "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/['’]/g, "").replace(/[^a-z0-9%°$+-]+/g, " ").trim();
}

// How well a name answers to the words given: all of it, its beginning, the
// words together, or each of them somewhere. Nothing less counts.
function likeness(name, words) {
  const [held, wanted] = [plainly(name), plainly(words)];
  if (!held || !wanted) return 0;
  if (held === wanted) return 4;
  if (held.startsWith(`${wanted} `)) return 3;
  if (` ${held} `.includes(` ${wanted} `)) return 2;
  const parts = held.split(" ");
  return wanted.split(" ").every((word) => parts.includes(word)) ? 1 : 0;
}

// The one of `items` that the words mean, by its names. Null when none does;
// an error that lists them when several do equally well.
function meant(items, words, namesOf, exact = false) {
  let [best, found] = [exact ? 3.5 : 0.5, []];
  for (const item of items) {
    const score = Math.max(...namesOf(item).map((name) => likeness(name, words)));
    if (score > best) [best, found] = [score, [item]];
    else if (score === best) found.push(item);
  }
  const names = [...new Set(found.map((item) => namesOf(item)[0]))];
  if (found.length > 1 && (names.length > 1 || exact)) throw new Error(`"${words}" could be any of these: ${names.slice(0, 8).join("; ")}. Say which, or give its number from a look.`);
  return found[0] ?? null;
}

function widgetMeant(words, exact = false) {
  const names = (widget) => [nameOf(widget), widget.id.replaceAll("-", " "), widget.type.replaceAll("-", " ")];
  // Those in view come first; one on another tab brings its tab with it.
  const others = layout.widgets.filter((widget) => !shownWidgets().includes(widget));
  const found = layout.widgets.find((widget) => widget.id === words) ?? meant(shownWidgets(), words, names, exact) ?? meant(others, words, names, exact);
  if (!found) throw new Error(`No widget here is called "${words}". Here are: ${shownWidgets().map(nameOf).join(", ")}.`);
  return found;
}

// ---- Doing ----

const waitFor = (milliseconds) => new Promise((done) => setTimeout(done, milliseconds));

// Wait until the page has stopped changing and nothing it asked for is still
// to come. A clock never stops changing, so that is not waited on for long.
async function settled() {
  const began = Date.now();
  let changed = began;
  const watch = new MutationObserver(() => (changed = Date.now()));
  watch.observe(document.body, { childList: true, subtree: true, characterData: true });
  await waitFor(260);
  while (Date.now() - began < SETTLE_MOST_MS) {
    if (!fetching && (Date.now() - changed > 200 || Date.now() - began > SETTLE_CLOCKS_MS)) break;
    await waitFor(60);
  }
  watch.disconnect();
}

// A ring where he pressed, for the person to follow.
function markPress(node) {
  const box = node.getBoundingClientRect();
  const ring = element("div", "hand-mark");
  const roomy = 6;
  Object.assign(ring.style, { left: `${box.left - roomy}px`, top: `${box.top - roomy}px`, width: `${box.width + 2 * roomy}px`, height: `${box.height + 2 * roomy}px` });
  document.body.append(ring);
  setTimeout(() => ring.remove(), 900);
}

async function bringIntoView(node) {
  const piece = node.getBoundingClientRect();
  const page = topPage()?.root;
  const seen = page ? overlap({ left: 0, top: 0, right: innerWidth, bottom: innerHeight }, page.getBoundingClientRect()) : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  if (whereabouts(piece, seen) === "view") return;
  node.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
  await waitFor(450);
}

async function openWidget(words, exact) {
  const widget = widgetMeant(words, exact);
  const name = nameOf(widget);
  closeSheet();
  if (maximizedId !== widget.id) {
    if (maximizedId !== null) restoreWidget();
    maximizeWidget(widget.id);
  }
  return `Opened ${name}.`;
}

// What on the page answers a tap, or on the whole dashboard, every tile's.
function pressable(everything = false) {
  const page = topPage();
  if (page) return [...piecesOf(page.root).filter((piece) => piece.node), ...(page.instance && !page.instance.details.length ? page.instance.kit.mapMarks() : [])];
  return shownWidgets().flatMap((widget) => {
    const instance = instances.get(widget.id);
    return instance ? piecesOf(instance.body, everything ? undefined : inPlace).filter((piece) => piece.node).map((piece) => ({ ...piece, widget })) : [];
  });
}

function itemMeant(words, exact, items) {
  const number = /^#?(\d+)$/.exec(words.trim())?.[1];
  const asNumber = number && numbered[number - 1];
  // A number is one from the last look, unless something is called that.
  if (asNumber && !items.some((item) => plainly(item.label) === number)) {
    if (!asNumber.node || asNumber.node.isConnected) return asNumber;
    return items.find((item) => item.label === asNumber.label) ?? null;
  }
  // The same name twice, once in view: the one in view.
  const inView = items.filter((item) => item.where === "view" || !item.node);
  return meant(inView, words, (item) => [item.label], exact) ?? meant(items, words, (item) => [item.label], exact);
}

async function press(words, exact) {
  if (topPage()?.form) throw new Error("The person has a form open over the dashboard. Leave it to them, or go back to close it.");
  let item = itemMeant(words, exact, pressable());
  if (!item && !topPage()) {
    // It is on a tile, where a tap would only open the widget: open that,
    // then press it there.
    const inside = itemMeant(words, exact, pressable(true));
    if (inside?.widget) {
      const name = nameOf(inside.widget);
      maximizeWidget(inside.widget.id);
      await settled();
      item = itemMeant(inside.label, false, pressable());
      if (!item) return `Opened ${name}, where "${inside.label}" is not something to press.`;
    }
  }
  if (!item) throw new Error(`Nothing here to press is called "${words}".`);
  const { node, label } = item;
  if (node?.disabled) throw new Error(`"${label}" cannot be pressed just now.`);
  if (node?.matches("a[href]")) throw new Error(`"${label}" is a link to a web page, which would leave the display: ${node.href}`);
  if (item.field && node.type !== "checkbox" && node.type !== "radio") throw new Error(`"${label}" is a field: type in it.`);
  if (node) {
    await bringIntoView(node);
    markPress(node);
  }
  byId("toast").hidden = true;
  handRefused = false;
  handUntil = Date.now() + HAND_HOLDS_MS;
  if (node) node.click();
  else item.press();
  await settled();
  if (handRefused) {
    // A widget may have changed its own copy before it was refused.
    await reloadLayout().catch(() => {});
    throw new Error(`"${label}" changes, sends or opens something, which only the person's own tap does here. Nothing was changed. If a tool of yours does it, use that.`);
  }
  const told = byId("toast").hidden ? "" : ` It said: "${wordsIn(byId("toast"), 200)}".`;
  return `Pressed "${label}".${told}`;
}

async function type(words, into) {
  const page = topPage();
  if (page?.form) throw new Error("The person has a form open over the dashboard. Leave it to them.");
  const fields = pressable().filter((item) => item.field && !/^(checkbox|radio|file|password)$/.test(item.node.type));
  const named = into ? itemMeant(into, false, fields) : null;
  // "Made in China" is words to type, and not "made" in a field called China.
  if (into && !named) words = `${words} in ${into}`;
  const field = named ?? fields.find((item) => item.where === "view") ?? fields[0];
  if (!field) throw new Error("There is no field here to type in.");
  const { node, label } = field;
  await bringIntoView(node);
  markPress(node);
  handRefused = false;
  handUntil = Date.now() + HAND_HOLDS_MS;
  let value = words;
  if (node.localName === "select") value = meant([...node.options], words, (option) => [option.text, option.value])?.value;
  if (value === undefined) throw new Error(`"${label}" has no choice called "${words}".`);
  // Set as a keyboard would, so that whatever watches the field hears of it.
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node), "value").set.call(node, value);
  node.dispatchEvent(new Event("input", { bubbles: true }));
  node.dispatchEvent(new Event("change", { bubbles: true }));
  if (node.localName === "input") {
    node.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    if (node.form && node.isConnected) node.form.requestSubmit();
  }
  await settled();
  if (handRefused) {
    await reloadLayout().catch(() => {});
    throw new Error(`What is typed in "${label}" is saved or sent, which only the person does here. Nothing was changed. If a tool of yours does it, use that.`);
  }
  return `Typed "${words}" in "${label}".`;
}

// What scrolls on a page: whichever has the most on screen of what can move
// that way, the page itself included.
function scrollerIn(root, sideways) {
  const moves = (node) => {
    const style = getComputedStyle(node);
    const room = sideways ? node.scrollWidth - node.clientWidth : node.scrollHeight - node.clientHeight;
    return room > 8 && node.clientHeight > 0 && /auto|scroll/.test(sideways ? style.overflowX : style.overflowY);
  };
  const around = [];
  for (let at = root; at && at !== document.documentElement; at = at.parentElement) around.push(at);
  const found = [...around, ...root.querySelectorAll("*")].filter((node) => isDrawn(node) && moves(node));
  // Upright, the widgets are stacked and it is the whole page that scrolls.
  const whole = document.scrollingElement;
  if (!sideways && whole.scrollHeight - whole.clientHeight > 8 && getComputedStyle(document.body).overflowY !== "hidden") found.push(whole);
  const area = (node) => node.clientWidth * node.clientHeight;
  return found.reduce((best, node) => (!best || area(node) > area(best) ? node : best), null);
}

async function scroll(way, widget) {
  const page = topPage();
  const instance = widget ? instances.get(widgetMeant(widget).id) : null;
  const root = instance?.body ?? page?.root ?? grid;
  const to = /^to (.+)$/.exec(way)?.[1];
  if (to && !/^(the )?(top|bottom|end|start)$/.test(to)) {
    const pieces = piecesOf(root);
    const found = meant(pieces, to, (piece) => [piece.label ?? piece.text]);
    if (!found) throw new Error(`"${to}" is not on this page.`);
    found.near.scrollIntoView({ block: "center", inline: "center", behavior: "smooth" });
    await waitFor(500);
    markPress(found.near);
    return `Scrolled to "${found.label ?? found.text}".`;
  }
  const where = to?.replace("the ", "").replace("end", "bottom").replace("start", "top") ?? way;
  if (!["up", "down", "left", "right", "top", "bottom"].includes(where)) throw new Error("Scroll up, down, left, right, to top, to bottom, or to some words on the page.");
  const sideways = where === "left" || where === "right";
  const scroller = scrollerIn(root, sideways);
  if (!scroller) throw new Error(page || instance ? "All of it is in view: there is nothing to scroll that way." : "The whole dashboard is in view. To scroll inside a widget, open it first.");
  const [at, view, all] = sideways ? [scroller.scrollLeft, scroller.clientWidth, scroller.scrollWidth] : [scroller.scrollTop, scroller.clientHeight, scroller.scrollHeight];
  const back = where === "up" || where === "left" || where === "top";
  if (back ? at < 4 : at + view > all - 4) throw new Error(`That is the ${back ? "start" : "end"} of it.`);
  const next = where === "top" ? 0 : where === "bottom" ? all : at + (back ? -1 : 1) * view * SCROLL_STEP;
  scroller.scrollTo({ [sideways ? "left" : "top"]: next, behavior: "smooth" });
  await waitFor(500);
  await settled();
  const left = sideways ? all - view - scroller.scrollLeft : all - view - scroller.scrollTop;
  return `Scrolled ${where}.${left < 4 ? " That is the end of it." : ""}`;
}

function openTab(words, exact) {
  const tabs = tabList();
  if (tabs.length < 2) throw new Error("This dashboard has no tabs.");
  const step = { next: 1, previous: -1 }[words];
  const tab = step ? tabs[(currentTab + step + tabs.length) % tabs.length] : meant(tabs, words, (one) => [one.title], exact);
  if (!tab) throw new Error(`There is no tab called "${words}". Here are: ${tabs.map((one) => one.title).join(", ")}.`);
  closeSheet();
  if (maximizedId !== null) restoreWidget();
  showTab(tab.title, true);
  return `Opened the ${tab.title} tab.`;
}

async function handDoes({ do: what, words = "", into = "", exact = false }) {
  // One just arrived at is still drawing.
  const until = Date.now() + 4000;
  while (!instances.size && Date.now() < until) await waitFor(100);
  if (!instances.size) throw new Error("This dashboard has not drawn yet.");
  if (what === "look") {
    await settled();
    return lookAround(words);
  }
  if (editing) throw new Error("The person is editing this dashboard.");
  if (what === "open") {
    const said = await openWidget(words, exact);
    await settled();
    return said;
  }
  if (what === "tab") {
    const said = openTab(words, exact);
    await settled();
    return said;
  }
  if (what === "press") return press(words, exact);
  if (what === "type") return type(words, into);
  if (what === "scroll") return scroll(words, into);
  const page = topPage();
  if (!page) throw new Error("The whole dashboard is showing: there is nothing to go back from.");
  page.close();
  if (what === "close") {
    closeSheet();
    if (maximizedId !== null) restoreWidget();
  }
  await settled();
  return topPage() ? "Went back a page." : "Back at the whole dashboard.";
}

async function handAsked({ id, step }) {
  const result = await handDoes(step).then(
    (said) => ({ ok: true, said }),
    (error) => ({ ok: false, said: error.message })
  );
  setTimeout(reportScreen, 100);
  ownFetch("/api/hand/answer", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, result: { ...result, dashboard: boardName } }) }).catch(() => {});
}
